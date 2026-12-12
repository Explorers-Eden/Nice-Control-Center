package eu.explorerseden.nicecontrolcenter.compat;

import java.util.Optional;
import java.util.function.BiConsumer;
import java.util.function.Consumer;

import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.FormattedText;
import net.minecraft.network.chat.Style;

/** Walks a text component piece by piece (from 26.4 on Minecraft stops after 65536 characters). */
public final class Texts {
	private Texts() {
	}

	/** Every piece of the text with its style. */
	public static void styled(Component text, BiConsumer<Style, String> out) {
		text.visitWithoutResult((style, s) -> {
			out.accept(style, s);
			return Optional.empty();
		}, Style.EMPTY);
	}

	/** The component's own text, without its siblings. */
	public static void own(Component text, Consumer<String> out) {
		text.getContents().visitUnbounded((FormattedText.ContentConsumer<Object>) s -> {
			out.accept(s);
			return Optional.empty();
		});
	}
}
