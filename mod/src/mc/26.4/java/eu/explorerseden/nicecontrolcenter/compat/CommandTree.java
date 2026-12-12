package eu.explorerseden.nicecontrolcenter.compat;

import java.util.Collections;
import java.util.IdentityHashMap;
import java.util.Map;
import java.util.WeakHashMap;
import java.util.function.Consumer;
import java.util.function.Predicate;

import com.mojang.brigadier.CommandDispatcher;
import com.mojang.brigadier.arguments.ArgumentType;
import com.mojang.brigadier.arguments.BoolArgumentType;
import com.mojang.brigadier.arguments.DoubleArgumentType;
import com.mojang.brigadier.arguments.FloatArgumentType;
import com.mojang.brigadier.arguments.IntegerArgumentType;
import com.mojang.brigadier.arguments.LongArgumentType;
import com.mojang.brigadier.arguments.StringArgumentType;
import com.mojang.brigadier.builder.ArgumentBuilder;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.builder.RequiredArgumentBuilder;
import com.mojang.brigadier.suggestion.SuggestionProvider;
import com.mojang.brigadier.tree.ArgumentCommandNode;
import com.mojang.brigadier.tree.CommandNode;

import net.fabricmc.fabric.api.command.v2.CommandRegistrationCallback;
import net.fabricmc.fabric.api.permission.v1.PermissionContext;
import net.fabricmc.fabric.api.permission.v1.PermissionPredicates;
import net.minecraft.commands.CommandSource;
import net.minecraft.commands.CommandSourceStack;
import net.minecraft.commands.arguments.BooleanArgument;
import net.minecraft.commands.arguments.DoubleArgument;
import net.minecraft.commands.arguments.FloatArgument;
import net.minecraft.commands.arguments.IntegerArgument;
import net.minecraft.commands.arguments.LongArgument;
import net.minecraft.commands.arguments.SerializableArgument;
import net.minecraft.commands.arguments.StringArgument;
import net.minecraft.commands.suggestions.CustomSuggestion;
import net.minecraft.commands.suggestions.SuggestionProviders;
import net.minecraft.network.chat.CommonComponents;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.server.permissions.LevelBasedPermissionSet;
import net.minecraft.server.permissions.PermissionProviderCheck;
import net.minecraft.server.permissions.PermissionSet;
import net.minecraft.world.phys.Vec2;
import net.minecraft.world.phys.Vec3;

/**
 * The server's commands from 26.4 on. Minecraft parses and suggests with two converted copies of the tree and only
 * accepts its own argument types, suggestions and permission checks in it. Ours are written the Brigadier way, so each
 * command is built in a tree of its own and goes into the server's with those three parts translated.
 */
public final class CommandTree {
	/** Brigadier's "everyone may" of a node without a check (one shared object, which Minecraft accepts). */
	private static final Predicate<CommandSourceStack> NO_CHECK = LiteralArgumentBuilder.<CommandSourceStack>literal("x").getRequirement();
	/** Translated check → the check as it was written. */
	private static final Map<Predicate<?>, Predicate<?>> WRITTEN = Collections.synchronizedMap(new WeakHashMap<>());

	private CommandTree() {
	}

	/** On Commands (CommandTreeMixin): the full tree, and its copies built anew. */
	public interface Holder {
		CommandDispatcher<CommandSourceStack> nicecontrolcenter$dispatcher();

		void nicecontrolcenter$rebuild();
	}

	/** Adds commands whenever the server builds its command tree (start and /reload). */
	public static void onRegister(Consumer<CommandDispatcher<CommandSourceStack>> commands) {
		CommandRegistrationCallback.EVENT.register((dispatcher, access, environment) -> {
			CommandDispatcher<CommandSourceStack> written = new CommandDispatcher<>();
			commands.accept(written);
			merge(written, dispatcher);
		});
	}

	public static CommandDispatcher<CommandSourceStack> dispatcher(MinecraftServer server) {
		return ((Holder) server.getCommands()).nicecontrolcenter$dispatcher();
	}

	/** Adds a command to the running server's tree; call changed() when done. */
	public static void add(CommandDispatcher<CommandSourceStack> dispatcher, LiteralArgumentBuilder<CommandSourceStack> command) {
		CommandDispatcher<CommandSourceStack> written = new CommandDispatcher<>();
		written.register(command);
		merge(written, dispatcher);
	}

	/** Makes what was added or removed count (sending it to players is up to the caller). */
	public static void changed(MinecraftServer server) {
		((Holder) server.getCommands()).nicecontrolcenter$rebuild();
	}

	/** The check as it was written, for reading the permission node out of it. */
	public static Predicate<?> written(Predicate<?> requirement) {
		Predicate<?> w = requirement == null ? null : WRITTEN.get(requirement);
		return w != null ? w : requirement;
	}

	private static void merge(CommandDispatcher<CommandSourceStack> written, CommandDispatcher<CommandSourceStack> into) {
		Map<CommandNode<CommandSourceStack>, CommandNode<CommandSourceStack>> done = new IdentityHashMap<>();
		for (CommandNode<CommandSourceStack> node : written.getRoot().getChildren()) top(node, into, done);
	}

	/** A whole command; what an alias points to goes first. */
	private static CommandNode<CommandSourceStack> top(CommandNode<CommandSourceStack> node, CommandDispatcher<CommandSourceStack> into,
			Map<CommandNode<CommandSourceStack>, CommandNode<CommandSourceStack>> done) {
		CommandNode<CommandSourceStack> known = done.get(node);
		if (known != null) return known;
		into.getRoot().addChild(convert(node, into, done));
		// With a command of that name already there, ours became part of it.
		CommandNode<CommandSourceStack> real = into.getRoot().getChild(node.getName());
		done.put(node, real);
		return real;
	}

	private static CommandNode<CommandSourceStack> convert(CommandNode<CommandSourceStack> node, CommandDispatcher<CommandSourceStack> into,
			Map<CommandNode<CommandSourceStack>, CommandNode<CommandSourceStack>> done) {
		ArgumentBuilder<CommandSourceStack, ?> b = node instanceof ArgumentCommandNode<CommandSourceStack, ?> a ? argument(a) : LiteralArgumentBuilder.literal(node.getName());
		if (node.getRequirement() != NO_CHECK) b.requires(check(node.getRequirement()));
		if (node.getCommand() != null) b.executes(node.getCommand());
		if (node.getRedirect() != null) b.forward(top(node.getRedirect(), into, done), node.getRedirectModifier(), node.isFork());
		CommandNode<CommandSourceStack> out = b.build();
		for (CommandNode<CommandSourceStack> child : node.getChildren()) out.addChild(convert(child, into, done));
		return out;
	}

	private static <T> RequiredArgumentBuilder<CommandSourceStack, T> argument(ArgumentCommandNode<CommandSourceStack, T> node) {
		RequiredArgumentBuilder<CommandSourceStack, T> b = RequiredArgumentBuilder.argument(node.getName(), type(node.getType()));
		if (node.getCustomSuggestions() != null) b.suggests(suggestions(node.getCustomSuggestions()));
		return b;
	}

	/** Brigadier's own argument types as Minecraft's; its own stay. */
	@SuppressWarnings("unchecked")
	private static <T> ArgumentType<T> type(ArgumentType<T> type) {
		if (type instanceof SerializableArgument.BrigadierWrapper<T>) return type;
		return (ArgumentType<T>) switch (type) {
			case StringArgumentType s -> switch (s.getType()) {
				case SINGLE_WORD -> StringArgument.word();
				case QUOTABLE_PHRASE -> StringArgument.string();
				case GREEDY_PHRASE -> StringArgument.greedyString();
			};
			case IntegerArgumentType i -> IntegerArgument.integer(i.getMinimum(), i.getMaximum());
			case LongArgumentType l -> LongArgument.longArg(l.getMinimum(), l.getMaximum());
			case DoubleArgumentType d -> DoubleArgument.doubleArg(d.getMinimum(), d.getMaximum());
			case FloatArgumentType f -> FloatArgument.floatArg(f.getMinimum(), f.getMaximum());
			case BoolArgumentType x -> BooleanArgument.bool();
			default -> throw new IllegalArgumentException("No such command argument in Minecraft: " + type);
		};
	}

	private static SuggestionProvider<CommandSourceStack> suggestions(SuggestionProvider<CommandSourceStack> written) {
		if (written instanceof CustomSuggestion.BrigadierWrapper<?>) return written;
		return SuggestionProviders.serverOnly((server, ctx, b) -> {
			CommandSourceStack source = ctx.getSource().entity() instanceof ServerPlayer p ? p.createCommandSourceStack() : server.createCommandSourceStack();
			return written.getSuggestions(as(ctx, source), b);
		});
	}

	/** The same arguments, asked by a real command source. */
	@SuppressWarnings("unchecked")
	private static com.mojang.brigadier.context.CommandContext<CommandSourceStack> as(com.mojang.brigadier.context.CommandContext<?> ctx, CommandSourceStack source) {
		return ((com.mojang.brigadier.context.CommandContext<CommandSourceStack>) ctx).copyFor(source);
	}

	private static Predicate<CommandSourceStack> check(Predicate<CommandSourceStack> written) {
		if (written instanceof PermissionProviderCheck<?>) return written;
		// "Needs permissions" for the clients (they ask before running it from a dialog or a link): what someone with none may do.
		boolean open;
		try {
			open = written.test(compiling(PermissionSet.NO_PERMISSIONS));
		} catch (RuntimeException e) {
			open = false;
		}
		Predicate<CommandSourceStack> out = PermissionPredicates.custom(context -> written.test(source(context)), open);
		WRITTEN.put(out, written);
		return out;
	}

	/** Who is asking: the running command's source, the player typing, or (functions being read) only a permission level. */
	private static CommandSourceStack source(PermissionContext context) {
		// As an object: for a player it isn't always what its key says.
		Object source = raw(context, PermissionContext.COMMAND_SOURCE_STACK);
		if (source instanceof CommandSourceStack s) return s;
		if (raw(context, PermissionContext.ENTITY) instanceof ServerPlayer p) return p.createCommandSourceStack();
		return compiling(LevelBasedPermissionSet.forLevel(context.permissionLevel()));
	}

	@SuppressWarnings("unchecked")
	private static Object raw(PermissionContext context, PermissionContext.Key<?> key) {
		return context.get((PermissionContext.Key<Object>) key);
	}

	/** A source without a server, as Minecraft itself used for reading functions before 26.4. */
	private static CommandSourceStack compiling(PermissionSet permissions) {
		return new CommandSourceStack(CommandSource.NULL, Vec3.ZERO, Vec2.ZERO, null, permissions, CommonComponents.EMPTY, null);
	}
}
