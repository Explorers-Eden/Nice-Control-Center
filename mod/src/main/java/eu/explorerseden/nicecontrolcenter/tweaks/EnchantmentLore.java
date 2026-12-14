package eu.explorerseden.nicecontrolcenter.tweaks;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;
import eu.explorerseden.nicecontrolcenter.NiceControlCenter;
import eu.explorerseden.nicecontrolcenter.web.PackLang;
import net.fabricmc.fabric.api.event.player.UseItemCallback;
import net.minecraft.ChatFormatting;
import net.minecraft.core.Holder;
import net.minecraft.core.component.DataComponents;
import net.minecraft.locale.Language;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.MutableComponent;
import net.minecraft.server.dialog.ActionButton;
import net.minecraft.server.dialog.CommonButtonData;
import net.minecraft.server.dialog.CommonDialogData;
import net.minecraft.server.dialog.DialogAction;
import net.minecraft.server.dialog.NoticeDialog;
import net.minecraft.server.dialog.body.DialogBody;
import net.minecraft.server.dialog.body.PlainMessage;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.tags.EnchantmentTags;
import net.minecraft.world.InteractionResult;
import net.minecraft.world.item.Item;
import net.minecraft.world.item.ItemStack;
import net.minecraft.world.item.Items;
import net.minecraft.world.item.enchantment.Enchantment;
import net.minecraft.world.item.enchantment.ItemEnchantments;

import java.io.InputStream;
import java.io.InputStreamReader;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.Optional;

/**
 * Readable enchanted books (like the Enchantment Lore mod): right-clicking an enchanted book opens a window with each
 * of its enchantments, the highest level, what it does and a bit of lore. Texts use Enchantment Lore's keys
 * (enchantment_lore.&lt;id&gt;.description and .lore), taken from the mods' language files, the data packs' (PackLang)
 * and, for the vanilla enchantments, the built-in copy of Enchantment Lore's texts (MIT, see its LICENSE.txt).
 */
public final class EnchantmentLore {
	private static final String BUILT_IN = "/assets/nicecontrolcenter/enchantment_lore/en_us.json";
	private static final int WIDTH = 300;
	private static volatile Map<String, String> builtIn;

	private EnchantmentLore() {
	}

	public static void register() {
		UseItemCallback.EVENT.register((player, level, hand) -> {
			if (!(player instanceof ServerPlayer p) || !TweaksControl.settings().books.readable) return InteractionResult.PASS;
			ItemStack stack = p.getItemInHand(hand);
			if (!stack.is(Items.ENCHANTED_BOOK)) return InteractionResult.PASS;
			// From the off hand only with nothing in the main hand: not every right-click with a tool.
			if (hand == net.minecraft.world.InteractionHand.OFF_HAND && !p.getMainHandItem().isEmpty()) return InteractionResult.PASS;
			open(p, stack);
			return InteractionResult.SUCCESS;
		});
	}

	static void open(ServerPlayer player, ItemStack book) {
		ItemEnchantments stored = book.getOrDefault(DataComponents.STORED_ENCHANTMENTS, ItemEnchantments.EMPTY);
		List<DialogBody> body = new ArrayList<>();
		if (stored.isEmpty()) body.add(line(Component.literal("This book holds no enchantments.").withStyle(ChatFormatting.GRAY)));
		boolean first = true;
		for (var entry : stored.entrySet()) {
			if (!first) body.add(line(Component.literal(" ")));
			first = false;
			Holder<Enchantment> holder = entry.getKey();
			body.addAll(page(holder, entry.getIntValue()));
		}
		CommonDialogData common = new CommonDialogData(book.getHoverName().copy(), Optional.empty(), true, false, DialogAction.CLOSE, body, List.of());
		ActionButton done = new ActionButton(new CommonButtonData(Component.literal("Done"), 150), Optional.empty());
		player.openDialog(Holder.direct(new NoticeDialog(common, done)));
	}

	/** One enchantment: its name and level, the highest level, the description and the lore. */
	private static List<DialogBody> page(Holder<Enchantment> holder, int level) {
		List<DialogBody> out = new ArrayList<>();
		Enchantment e = holder.value();
		boolean curse = holder.is(EnchantmentTags.CURSE);
		MutableComponent name = Enchantment.getFullname(holder, level).copy().withStyle(curse ? ChatFormatting.RED : ChatFormatting.GOLD, ChatFormatting.BOLD);
		out.add(line(name));
		int max = e.getMaxLevel();
		out.add(line(Component.literal("Max level: ").withStyle(ChatFormatting.GRAY).append(levelName(max).copy().withStyle(ChatFormatting.WHITE))));
		String id = holder.unwrapKey().map(k -> k.identifier().toString()).orElse("");
		String description = text("enchantment_lore." + id + ".description");
		String lore = text("enchantment_lore." + id + ".lore");
		if (description != null) {
			out.add(line(Component.literal(description).withStyle(ChatFormatting.WHITE)));
		} else {
			out.add(line(Component.literal("Goes on: ").withStyle(ChatFormatting.GRAY).append(items(e))));
			List<Component> exclusive = new ArrayList<>();
			e.exclusiveSet().stream().filter(h -> !h.equals(holder)).forEach(h -> exclusive.add(h.value().description()));
			if (!exclusive.isEmpty()) out.add(line(Component.literal("Can't be combined with: ").withStyle(ChatFormatting.GRAY).append(join(exclusive, 8))));
		}
		if (lore != null) out.add(line(Component.literal(lore).withStyle(ChatFormatting.DARK_PURPLE, ChatFormatting.ITALIC)));
		return out;
	}

	/** Roman numerals the client knows (enchantment.level.1 to 10), plain numbers above. */
	private static Component levelName(int level) {
		return level >= 1 && level <= 10 ? Component.translatable("enchantment.level." + level) : Component.literal(Integer.toString(level));
	}

	/** The items it goes on, named in the player's language; a long list is cut short. */
	private static Component items(Enchantment e) {
		List<Component> names = new ArrayList<>();
		for (Holder<Item> item : e.definition().supportedItems()) names.add(Component.translatable(item.value().getDescriptionId()));
		return names.isEmpty() ? Component.literal("anything") : join(names, 8);
	}

	private static MutableComponent join(List<Component> parts, int most) {
		MutableComponent out = Component.empty().withStyle(ChatFormatting.WHITE);
		for (int i = 0; i < Math.min(most, parts.size()); i++) {
			if (i > 0) out.append(", ");
			out.append(parts.get(i));
		}
		if (parts.size() > most) out.append(" and " + (parts.size() - most) + " more");
		return out;
	}

	private static DialogBody line(Component text) {
		return new PlainMessage(text, WIDTH);
	}

	/** The mods' texts first (the server's language holds them), then the data packs', then the built-in vanilla ones. */
	private static String text(String key) {
		Language language = Language.getInstance();
		if (language.has(key)) return language.getOrDefault(key);
		String pack = PackLang.text(key);
		if (pack != null) return pack;
		return builtIn().get(key);
	}

	private static Map<String, String> builtIn() {
		Map<String, String> map = builtIn;
		if (map != null) return map;
		Map<String, String> read = new HashMap<>();
		try (InputStream in = EnchantmentLore.class.getResourceAsStream(BUILT_IN)) {
			if (in != null) {
				JsonObject o = JsonParser.parseReader(new InputStreamReader(in, StandardCharsets.UTF_8)).getAsJsonObject();
				for (Map.Entry<String, JsonElement> en : o.entrySet()) read.put(en.getKey(), en.getValue().getAsString());
			}
		} catch (Exception ex) {
			NiceControlCenter.LOGGER.warn("Tweaks: the built-in enchantment texts couldn't be read: {}", ex.toString());
		}
		builtIn = Map.copyOf(read);
		return builtIn;
	}
}
