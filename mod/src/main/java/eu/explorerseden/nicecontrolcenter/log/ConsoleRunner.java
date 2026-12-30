package eu.explorerseden.nicecontrolcenter.log;

import java.util.ArrayList;
import java.util.List;

import net.minecraft.commands.CommandSource;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.network.chat.Component;
import net.minecraft.server.MinecraftServer;

import eu.explorerseden.nicecontrolcenter.NiceControlCenter;
import eu.explorerseden.nicecontrolcenter.mixin.CommandSourceStackAccessor;

/** Runs a command from the dashboard console with full rights, like the server console, and collects its output. */
public final class ConsoleRunner {
	private ConsoleRunner() {
	}

	/** Who runs what games, head hunts, dungeons and rogue runs pay out. */
	private static final java.util.Set<String> GAMES = java.util.Set.of("Game", "Dungeon", "Rogue");

	/** A command source of a game's payout: it stays with the command through "execute" and functions, also when it only runs later. */
	private interface GamePayout {
	}

	/** Collects what a command prints. */
	private static class Capture implements CommandSource {
		private final List<String> output;

		Capture(List<String> output) {
			this.output = output;
		}

		@Override
		public void sendSystemMessage(Component message) {
			output.add(message.getString());
		}

		@Override
		public boolean acceptsSuccess() {
			return true;
		}

		@Override
		public boolean acceptsFailure() {
			return true;
		}

		@Override
		public boolean shouldInformAdmins() {
			// Like the console: operators see "[Server: …]" for commands that change things.
			return true;
		}
	}

	private static final class GameCapture extends Capture implements GamePayout {
		GameCapture(List<String> output) {
			super(output);
		}
	}

	/** The server's own source, marked as a game's payout (Rewards rules a game set off). */
	private record GameServer(MinecraftServer server) implements CommandSource, GamePayout {
		@Override
		public void sendSystemMessage(Component message) {
			server.sendSystemMessage(message);
		}

		@Override
		public boolean acceptsSuccess() {
			return server.acceptsSuccess();
		}

		@Override
		public boolean acceptsFailure() {
			return server.acceptsFailure();
		}

		@Override
		public boolean shouldInformAdmins() {
			return server.shouldInformAdmins();
		}
	}

	/** The same command source, marked as a game's payout. */
	public static CommandSourceStack asGame(MinecraftServer server, CommandSourceStack stack) {
		return stack.withSource(new GameServer(server));
	}

	/** Whether a command is part of what a game pays out (the points boost counts there). */
	public static boolean fromGame(CommandSourceStack stack) {
		return ((CommandSourceStackAccessor) stack).nicecontrolcenter$source() instanceof GamePayout;
	}

	/** Server thread. Returns the lines the command printed. */
	public static List<String> run(MinecraftServer server, String command) {
		return run(server, command, "Dashboard");
	}

	/** Runs a command of the mod's own (dungeon spawns) with full rights and no output: nothing in chat or the log. */
	public static void quiet(MinecraftServer server, String command) {
		server.getCommands().performPrefixedCommand(server.createCommandSourceStack().withSuppressedOutput(), command.strip().replaceFirst("^/", ""));
	}

	/** Output lines and whether the command succeeded. */
	public record Result(List<String> lines, boolean ok) {
	}

	/** Like {@link #run(MinecraftServer, String)}, logged as run by {@code who}. */
	public static List<String> run(MinecraftServer server, String command, String who) {
		return runChecked(server, command, who).lines();
	}

	/**
	 * Runs a command and reports whether it worked. A command that doesn't even parse (unknown or
	 * wrong syntax) never reaches the result callback, so it counts as failed.
	 */
	public static Result runChecked(MinecraftServer server, String command, String who) {
		String text = command.strip();
		if (text.startsWith("/")) {
			text = text.substring(1);
		}
		List<String> output = new ArrayList<>();
		if (text.isEmpty()) {
			return new Result(output, true);
		}
		CommandSource capture = GAMES.contains(who) ? new GameCapture(output) : new Capture(output);
		NiceControlCenter.LOGGER.info("Console: {} ran: /{}", who, text);
		boolean[] result = {false, false};
		server.getCommands().performPrefixedCommand(server.createCommandSourceStack().withSource(capture).withCallback((success, value) -> {
			result[0] = true;
			result[1] |= success;
		}), text);
		return new Result(output, result[0] && result[1]);
	}
}
