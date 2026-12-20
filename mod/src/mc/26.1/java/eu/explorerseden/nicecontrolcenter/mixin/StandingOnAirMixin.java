package eu.explorerseden.nicecontrolcenter.mixin;

import org.spongepowered.asm.mixin.Mixin;

/** The "standing on air" check (MC-311727) came with 26.3; before it there's nothing to fix. */
@Mixin(net.minecraft.server.network.ServerGamePacketListenerImpl.class)
public abstract class StandingOnAirMixin {
}
