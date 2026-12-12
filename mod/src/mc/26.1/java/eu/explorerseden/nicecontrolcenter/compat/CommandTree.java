package eu.explorerseden.nicecontrolcenter.compat;

import java.util.function.Consumer;
import java.util.function.Predicate;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;

import net.fabricmc.fabric.api.command.v2.CommandRegistrationCallback;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.server.MinecraftServer;

/** The server's commands. Before 26.4 Minecraft runs Brigadier's tree as it is, so there's nothing to convert. */
public final class CommandTree {
	private CommandTree() {
	}

	/** Adds commands whenever the server builds its command tree (start and /reload). */
	public static void onRegister(Consumer<CommandDispatcher<CommandSourceStack>> commands) {
		CommandRegistrationCallback.EVENT.register((dispatcher, access, environment) -> commands.accept(dispatcher));
	}

	public static CommandDispatcher<CommandSourceStack> dispatcher(MinecraftServer server) {
		return server.getCommands().getDispatcher();
	}

	/** Adds a command to the running server's tree; call changed() when done. */
	public static void add(CommandDispatcher<CommandSourceStack> dispatcher, LiteralArgumentBuilder<CommandSourceStack> command) {
		dispatcher.register(command);
	}

	/** Makes what was added or removed count (sending it to players is up to the caller). */
	public static void changed(MinecraftServer server) {
	}

	/** The check as it was written, for reading the permission node out of it. */
	public static Predicate<?> written(Predicate<?> requirement) {
		return requirement;
	}
}
