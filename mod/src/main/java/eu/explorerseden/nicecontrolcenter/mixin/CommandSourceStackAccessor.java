package eu.explorerseden.nicecontrolcenter.mixin;

import net.minecraft.commands.CommandSource;
import net.minecraft.commands.CommandSourceStack;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.gen.Accessor;

/** Who a command runs for: games' payouts are told apart from an admin's (ConsoleRunner.fromGame). */
@Mixin(CommandSourceStack.class)
public interface CommandSourceStackAccessor {
	@Accessor("source")
	CommandSource nicecontrolcenter$source();
}
