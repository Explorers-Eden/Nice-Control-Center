package eu.explorerseden.nicecontrolcenter.command;

import java.util.Arrays;
import java.util.Locale;
import java.util.concurrent.CompletableFuture;
import java.util.stream.Stream;

import com.mojang.brigadier.arguments.ArgumentType;
import com.mojang.brigadier.builder.LiteralArgumentBuilder;
import com.mojang.brigadier.builder.RequiredArgumentBuilder;
import com.mojang.brigadier.suggestion.Suggestions;
import com.mojang.brigadier.suggestion.SuggestionsBuilder;

import net.minecraft.commands.CommandSourceStack;

/**
 * Building blocks for commands that work the same in every Minecraft version. Commands are written with plain
 * Brigadier (its argument types, any check, any suggestions) and registered through compat.CommandTree, which turns
 * them into what the version accepts. Minecraft's own Commands.literal and Commands.argument refuse those from 26.4 on.
 */
public final class Cmd {
	private Cmd() {
	}

	public static LiteralArgumentBuilder<CommandSourceStack> literal(String name) {
		return LiteralArgumentBuilder.literal(name);
	}

	public static <T> RequiredArgumentBuilder<CommandSourceStack, T> argument(String name, ArgumentType<T> type) {
		return RequiredArgumentBuilder.argument(name, type);
	}

	/** Suggests the values what's typed so far matches: from the start, or from a part after . _ or / (as vanilla does). */
	public static CompletableFuture<Suggestions> suggest(Iterable<String> values, SuggestionsBuilder b) {
		String typed = b.getRemaining().toLowerCase(Locale.ROOT);
		for (String v : values) if (matches(typed, v.toLowerCase(Locale.ROOT))) b.suggest(v);
		return b.buildFuture();
	}

	public static CompletableFuture<Suggestions> suggest(Stream<String> values, SuggestionsBuilder b) {
		return suggest(values::iterator, b);
	}

	public static CompletableFuture<Suggestions> suggest(String[] values, SuggestionsBuilder b) {
		return suggest(Arrays.asList(values), b);
	}

	private static boolean matches(String typed, String value) {
		for (int i = 0; i <= value.length() - typed.length(); i++) {
			if ((i == 0 || "._/".indexOf(value.charAt(i - 1)) >= 0) && value.startsWith(typed, i)) return true;
		}
		return false;
	}
}
