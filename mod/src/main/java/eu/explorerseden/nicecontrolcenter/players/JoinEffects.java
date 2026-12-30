package eu.explorerseden.nicecontrolcenter.players;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.Iterator;
import java.util.List;
import java.util.Map;
import java.util.Optional;
import java.util.UUID;

import net.fabricmc.fabric.api.event.lifecycle.v1.ServerLifecycleEvents;
import net.fabricmc.fabric.api.event.lifecycle.v1.ServerTickEvents;
import net.minecraft.ChatFormatting;
import net.minecraft.core.Holder;
import net.minecraft.core.particles.BlockParticleOption;
import net.minecraft.core.particles.ColorParticleOption;
import net.minecraft.core.particles.DustParticleOptions;
import net.minecraft.core.particles.ParticleOptions;
import net.minecraft.core.particles.ParticleTypes;
import net.minecraft.core.registries.BuiltInRegistries;
import net.minecraft.nbt.CompoundTag;
import net.minecraft.nbt.Tag;
import net.minecraft.network.chat.ClickEvent;
import net.minecraft.network.chat.Component;
import net.minecraft.network.chat.HoverEvent;
import net.minecraft.network.chat.MutableComponent;
import net.minecraft.network.protocol.game.ClientboundSoundPacket;
import net.minecraft.resources.Identifier;
import net.minecraft.server.MinecraftServer;
import net.minecraft.server.dialog.ActionButton;
import net.minecraft.server.dialog.CommonButtonData;
import net.minecraft.server.dialog.CommonDialogData;
import net.minecraft.server.dialog.DialogAction;
import net.minecraft.server.dialog.MultiActionDialog;
import net.minecraft.server.dialog.action.CustomAll;
import net.minecraft.server.dialog.body.DialogBody;
import net.minecraft.server.dialog.body.PlainMessage;
import net.minecraft.server.level.ServerLevel;
import net.minecraft.server.level.ServerPlayer;
import net.minecraft.sounds.SoundEvent;
import net.minecraft.sounds.SoundSource;
import net.minecraft.util.RandomSource;
import net.minecraft.world.level.block.Block;
import net.minecraft.world.level.block.Blocks;
import net.minecraft.world.phys.Vec3;

import eu.explorerseden.nicecontrolcenter.Rewards;
import eu.explorerseden.nicecontrolcenter.command.Cmd;
import eu.explorerseden.nicecontrolcenter.command.Everyone;
import eu.explorerseden.nicecontrolcenter.compat.CommandTree;

/**
 * Join and leave effects (the reward "joineffect", see {@link Rewards#EFFECTS}): a short burst of particles with a
 * sound where a player appears or leaves. /joineffect picks from the ones they own (kept in {@link Perks}); its
 * buttons send "nicecontrolcenter:joineffect/…" (checked again here).
 */
public final class JoinEffects {
	/** After joining: late enough for the player to see it and to be where the server sends them. */
	private static final int JOIN_WAIT = 40;
	private static final int PULSES = 4;
	private static final int PULSE_TICKS = 5;
	private static final long AGAIN_MS = 60_000;

	/** What's still to come of a burst; only = the one player who sees it (a preview), or null for everyone near. */
	private static final class Burst {
		ServerLevel level;
		Vec3 at;
		String effect;
		ServerPlayer only;
		int tick;
	}

	private static final List<Burst> bursts = new ArrayList<>();
	/** Who just joined → the tick their effect plays. */
	private static final Map<UUID, Integer> waiting = new HashMap<>();
	/** "join:uuid" / "leave:uuid" → when it played last. */
	private static final Map<String, Long> last = new HashMap<>();
	private static boolean stopping;

	private JoinEffects() {
	}

	public static void register() {
		ServerLifecycleEvents.SERVER_STARTED.register(s -> {
			stopping = false;
			bursts.clear();
			waiting.clear();
			last.clear();
		});
		ServerLifecycleEvents.SERVER_STOPPING.register(s -> stopping = true);
		ServerTickEvents.END_SERVER_TICK.register(JoinEffects::tick);
		// Only with the panel (PanelFeatures), like the rewards themselves.
		if (eu.explorerseden.nicecontrolcenter.core.PanelFeatures.on()) CommandTree.onRegister(d -> d.register(
				Cmd.literal("joineffect").requires(Everyone.unless("nicecontrolcenter.joineffect.use")).executes(ctx -> {
					open(ctx.getSource().getPlayerOrException());
					return 1;
				})));
	}

	// ---------------------------------------------------------------- playing

	public static void joined(ServerPlayer p) {
		if (!eu.explorerseden.nicecontrolcenter.core.PanelFeatures.on()) return;
		for (String gone : Perks.dropOldEffects(p.getStringUUID())) {
			Rewards.Effect e = Rewards.effect(gone);
			if (e != null) p.sendSystemMessage(Component.literal("Your join and leave effect " + e.label() + " has run out.").withStyle(ChatFormatting.YELLOW));
		}
		Perks.Holder h = Perks.holder(p.getStringUUID());
		if (h != null && Perks.hasEffect(p.getStringUUID(), h.joinEffect)) waiting.put(p.getUUID(), p.level().getServer().getTickCount() + JOIN_WAIT);
	}

	public static void left(ServerPlayer p) {
		if (!eu.explorerseden.nicecontrolcenter.core.PanelFeatures.on()) return;
		waiting.remove(p.getUUID());
		bursts.removeIf(b -> b.only == p);
		Perks.Holder h = Perks.holder(p.getStringUUID());
		if (stopping || h == null) return;
		play(p, "leave", h.leaveEffect);
	}

	private static void play(ServerPlayer p, String when, String effect) {
		if (!Perks.hasEffect(p.getStringUUID(), effect) || p.isSpectator() || p.isInvisible()) return;
		long now = System.currentTimeMillis();
		String key = when + ":" + p.getStringUUID();
		if (now - last.getOrDefault(key, 0L) < AGAIN_MS) return;
		last.values().removeIf(t -> now - t >= AGAIN_MS);
		last.put(key, now);
		start(p.level(), p.position(), effect, null);
	}

	private static void start(ServerLevel level, Vec3 at, String effect, ServerPlayer only) {
		Burst b = new Burst();
		b.level = level;
		b.at = at;
		b.effect = effect;
		b.only = only;
		bursts.add(b);
	}

	private static void tick(MinecraftServer server) {
		if (!waiting.isEmpty()) {
			for (Iterator<Map.Entry<UUID, Integer>> it = waiting.entrySet().iterator(); it.hasNext();) {
				Map.Entry<UUID, Integer> w = it.next();
				if (w.getValue() > server.getTickCount()) continue;
				it.remove();
				ServerPlayer p = server.getPlayerList().getPlayer(w.getKey());
				Perks.Holder h = p == null ? null : Perks.holder(p.getStringUUID());
				if (h != null) play(p, "join", h.joinEffect);
			}
		}
		if (bursts.isEmpty()) return;
		for (Iterator<Burst> it = bursts.iterator(); it.hasNext();) {
			Burst b = it.next();
			if (b.tick == 0) sound(b);
			if (b.tick % PULSE_TICKS == 0) pulse(b);
			if (++b.tick > (PULSES - 1) * PULSE_TICKS) it.remove();
		}
	}

	/** Particles of one kind in each pulse, and how fast they fly off (0 = they just float). */
	private record Part(ParticleOptions type, int count, double speed) {
	}

	private record Look(String sound, float volume, float pitch, Part... parts) {
	}

	private static Part dust(int color) {
		return new Part(new DustParticleOptions(color, 1.2f), 9, 0);
	}

	private static Part falling(Block block, int count) {
		return new Part(new BlockParticleOption(ParticleTypes.FALLING_DUST, block.defaultBlockState()), count, 0);
	}

	private static Part part(ParticleOptions type, int count, double speed) {
		return new Part(type, count, speed);
	}

	/** What an effect looks and sounds like; the races have the dust colours Fabled Roots shows them with. */
	private static Look look(String effect) {
		return switch (effect) {
			case "fireworks" -> new Look("entity.firework_rocket.twinkle", 0.6f, 1f, part(ParticleTypes.FIREWORK, 14, 0.1));
			case "hearts" -> new Look("block.amethyst_block.chime", 0.6f, 1.2f, part(ParticleTypes.HEART, 5, 0));
			case "notes" -> new Look("block.note_block.chime", 0.6f, 1f, part(ParticleTypes.NOTE, 5, 1));
			case "petals" -> new Look("block.cherry_leaves.place", 0.8f, 1f, part(ParticleTypes.CHERRY_LEAVES, 14, 0));
			case "totem" -> new Look("item.totem.use", 0.3f, 1f, part(ParticleTypes.TOTEM_OF_UNDYING, 14, 0.25));
			case "sculk" -> new Look("block.sculk_catalyst.bloom", 0.8f, 1f, part(ParticleTypes.SCULK_SOUL, 5, 0.03), part(ParticleTypes.SCULK_CHARGE_POP, 10, 0.03));

			case "frostborne" -> new Look("block.powder_snow.place", 0.8f, 1f, part(ParticleTypes.SNOWFLAKE, 12, 0.03), dust(0xA9D6E5));
			case "netherian" -> new Look("item.firecharge.use", 0.5f, 1f, part(ParticleTypes.FLAME, 10, 0.03), part(ParticleTypes.LAVA, 2, 0), dust(0xB23333));
			case "endling" -> new Look("entity.enderman.teleport", 0.5f, 1f, part(ParticleTypes.REVERSE_PORTAL, 14, 0.1), dust(0x5D3A9B));
			case "dunesworn" -> new Look("block.sand.break", 0.8f, 0.8f, falling(Blocks.SAND, 12), dust(0xC2A76D));
			case "moonshroud" -> new Look("entity.phantom.flap", 0.6f, 1.2f, part(ParticleTypes.END_ROD, 6, 0.02), dust(0xB0B7D6));
			case "orebringer" -> new Look("block.smithing_table.use", 0.5f, 1f, part(ParticleTypes.WAX_ON, 8, 1), part(ParticleTypes.ELECTRIC_SPARK, 5, 0.3), dust(0x857A6F));
			case "turtlekin" -> new Look("entity.player.splash", 0.4f, 1.2f, part(ParticleTypes.SPLASH, 12, 0.1), part(ParticleTypes.BUBBLE_POP, 6, 0.02), dust(0x3C92A4));
			case "aetherian" -> new Look("entity.breeze.jump", 0.5f, 1.2f, part(ParticleTypes.CLOUD, 8, 0.04), dust(0xD4F1FF));
			case "oakhearted" -> new Look("block.azalea_leaves.place", 0.8f, 0.9f, part(ColorParticleOption.create(ParticleTypes.TINTED_LEAVES, 0xFF5E9D34), 10, 0), dust(0x5B7B4D));
			case "palehearted" -> new Look("entity.creaking.twitch", 0.6f, 1f, part(ParticleTypes.PALE_OAK_LEAVES, 10, 0), dust(0xE8DADA));

			case "deepblue" -> new Look("block.conduit.activate", 0.6f, 1.2f, part(ParticleTypes.GLOW, 6, 0), part(ParticleTypes.NAUTILUS, 8, 0.3), part(ParticleTypes.BUBBLE_POP, 6, 0.02));
			case "waypoint" -> new Look("block.lodestone.place", 0.8f, 1.2f, part(ParticleTypes.PORTAL, 14, 0.5), part(ParticleTypes.END_ROD, 5, 0.05));
			case "enchanter" -> new Look("block.enchantment_table.use", 0.7f, 1f, part(ParticleTypes.ENCHANT, 16, 0.5), part(ParticleTypes.ENCHANTED_HIT, 5, 0.1));
			case "gooey" -> new Look("entity.slime.squish", 0.7f, 1f, part(ParticleTypes.ITEM_SLIME, 14, 0.1));
			case "bigcatch" -> new Look("entity.fishing_bobber.splash", 0.4f, 1f, part(ParticleTypes.FISHING, 10, 0.05), part(ParticleTypes.SPLASH, 12, 0.1));
			default -> null;
		};
	}

	/** Around the body, from the feet to just over the head. */
	private static void pulse(Burst b) {
		Look look = look(b.effect);
		if (look == null) return;
		RandomSource r = b.level.getRandom();
		for (Part part : look.parts()) {
			for (int i = 0; i < part.count(); i++) {
				double angle = r.nextDouble() * Math.PI * 2;
				double away = 0.5 + r.nextDouble() * 0.7;
				double x = b.at.x + Math.cos(angle) * away;
				double y = b.at.y + 0.1 + r.nextDouble() * 2.2;
				double z = b.at.z + Math.sin(angle) * away;
				// A note's colour comes in the first of the three numbers.
				boolean note = part.type() == ParticleTypes.NOTE;
				int n = note ? 0 : 1;
				double colour = note ? r.nextDouble() : 0;
				if (b.only != null) b.level.sendParticles(b.only, part.type(), false, false, x, y, z, n, colour, 0, 0, part.speed());
				else b.level.sendParticles(part.type(), x, y, z, n, colour, 0, 0, part.speed());
			}
		}
	}

	private static void sound(Burst b) {
		Look look = look(b.effect);
		SoundEvent sound = look == null ? null : BuiltInRegistries.SOUND_EVENT.getValue(Identifier.withDefaultNamespace(look.sound()));
		if (sound == null) return;
		if (b.only != null) b.only.connection.send(new ClientboundSoundPacket(BuiltInRegistries.SOUND_EVENT.wrapAsHolder(sound), SoundSource.PLAYERS, b.at.x, b.at.y, b.at.z, look.volume(), look.pitch(), b.level.getRandom().nextLong()));
		else b.level.playSound(null, b.at.x, b.at.y, b.at.z, sound, SoundSource.PLAYERS, look.volume(), look.pitch());
	}

	// ---------------------------------------------------------------- the menu

	private static CompoundTag args(String effect) {
		CompoundTag tag = new CompoundTag();
		tag.putString("effect", effect);
		return tag;
	}

	private static Identifier action(String what) {
		return Identifier.fromNamespaceAndPath("nicecontrolcenter", "joineffect/" + what);
	}

	private static MutableComponent link(String label, String hover, String what, String effect, ChatFormatting color) {
		return Component.literal("[ " + label + " ]").withStyle(st -> st.withColor(color).withBold(true)
				.withClickEvent(new ClickEvent.Custom(action(what), Optional.of(args(effect))))
				.withHoverEvent(new HoverEvent.ShowText(Component.literal(hover))));
	}

	private static ActionButton button(String label, String hover, String what) {
		return new ActionButton(new CommonButtonData(Component.literal(label), Optional.of(Component.literal(hover)), 150), Optional.of(new CustomAll(action(what), Optional.of(args("off")))));
	}

	private static String shown(String uuid, String effect) {
		return Perks.hasEffect(uuid, effect) && Rewards.effect(effect) != null ? Rewards.effect(effect).label() : "Off";
	}

	/** The effects they own, each to put on for joining or leaving, with a preview. */
	public static void open(ServerPlayer p) {
		String uuid = p.getStringUUID();
		Perks.dropOldEffects(uuid);
		Perks.Holder h = Perks.holder(uuid);
		if (h == null || h.effects.isEmpty()) {
			p.sendSystemMessage(Component.literal("You have no join and leave effects yet. They come as rewards.").withStyle(ChatFormatting.GRAY));
			return;
		}
		List<DialogBody> body = new ArrayList<>();
		body.add(new PlainMessage(Component.literal("Joining: ").withStyle(ChatFormatting.GRAY)
				.append(Component.literal(shown(uuid, h.joinEffect)).withStyle(ChatFormatting.GOLD))
				.append(Component.literal("   Leaving: ").withStyle(ChatFormatting.GRAY))
				.append(Component.literal(shown(uuid, h.leaveEffect)).withStyle(ChatFormatting.GOLD)), 310));
		for (Rewards.Effect e : Rewards.EFFECTS) {
			if (!Perks.hasEffect(uuid, e.id())) continue;
			long until = h.effects.get(e.id());
			boolean join = e.id().equals(h.joinEffect);
			boolean leave = e.id().equals(h.leaveEffect);
			body.add(new PlainMessage(Component.literal(e.label()).withStyle(ChatFormatting.WHITE, ChatFormatting.BOLD)
					.append(Component.literal(" · " + (until == -1 ? "for good" : Perks.human(until - System.currentTimeMillis()) + " left") + "\n").withStyle(st -> st.withColor(ChatFormatting.GRAY).withBold(false)))
					.append(link(join ? "✔ Join" : "Join", "Plays when you join", "join", e.id(), join ? ChatFormatting.GREEN : ChatFormatting.GRAY)).append(" ")
					.append(link(leave ? "✔ Leave" : "Leave", "Plays when you leave", "leave", e.id(), leave ? ChatFormatting.GREEN : ChatFormatting.GRAY)).append(" ")
					.append(link("Preview", "Closes this and shows it in front of you (only you see it)", "preview", e.id(), ChatFormatting.AQUA)), 310));
		}
		CommonDialogData common = new CommonDialogData(Component.literal("Join and leave effects"), Optional.empty(), true, false, DialogAction.CLOSE, body, List.of());
		List<ActionButton> buttons = List.of(button("Join: off", "Nothing plays when you join", "join"), button("Leave: off", "Nothing plays when you leave", "leave"));
		p.openDialog(Holder.direct(new MultiActionDialog(common, buttons, Optional.of(new ActionButton(new CommonButtonData(Component.literal("Close"), 150), Optional.empty())), 2)));
	}

	/** A button was clicked ({@code what} after "joineffect/"). Server thread. */
	public static void handle(ServerPlayer p, String what, Optional<Tag> payload) {
		String effect = payload.orElse(null) instanceof CompoundTag t ? t.getStringOr("effect", "") : "";
		switch (what) {
			case "join", "leave" -> {
				Perks.chooseEffect(p.getStringUUID(), what.equals("join"), effect);
				open(p);
			}
			case "preview" -> {
				if (!Perks.hasEffect(p.getStringUUID(), effect) || bursts.stream().anyMatch(b -> b.only == p)) return;
				Vec3 look = Vec3.directionFromRotation(0, p.getYRot());
				start(p.level(), p.position().add(look.scale(2.5)), effect, p);
				p.sendOverlayMessage(Component.literal(shown(p.getStringUUID(), effect) + " · /joineffect to go back").withStyle(ChatFormatting.GOLD));
			}
			default -> {
			}
		}
	}
}
