package eu.explorerseden.nicecontrolcenter.mixin;

import java.util.Set;

import com.llamalad7.mixinextras.injector.wrapmethod.WrapMethod;
import com.llamalad7.mixinextras.injector.wrapoperation.Operation;

import org.spongepowered.asm.mixin.Mixin;

import net.minecraft.core.Holder;
import net.minecraft.server.level.WorldGenRegion;
import net.minecraft.world.level.LevelHeightAccessor;
import net.minecraft.world.level.StructureManager;
import net.minecraft.world.level.biome.Biome;
import net.minecraft.world.level.biome.NoiseBiomeResolver;
import net.minecraft.world.level.chunk.CarvingMask;
import net.minecraft.world.level.chunk.ChunkAccess;
import net.minecraft.world.level.levelgen.NoiseBasedChunkGenerator;
import net.minecraft.world.level.levelgen.NoiseSettings;
import net.minecraft.world.level.levelgen.RandomState;
import net.minecraft.world.level.levelgen.VerticalAnchor;
import net.minecraft.world.level.levelgen.blending.Blender;

import eu.explorerseden.nicecontrolcenter.worldgen.WorldgenTracker;

/** Terrain and carver stages of the default (noise) generator. From 26.4 on terrain and its surface are made in one go, with the carvers planned first. */
@Mixin(NoiseBasedChunkGenerator.class)
public abstract class NoiseBasedChunkGeneratorMixin {
	@WrapMethod(method = "buildTerrain(Lnet/minecraft/world/level/chunk/ChunkAccess;Lnet/minecraft/world/level/levelgen/blending/Blender;Lnet/minecraft/world/level/levelgen/RandomState;Lnet/minecraft/world/level/StructureManager;Lnet/minecraft/server/level/WorldGenRegion;Ljava/util/Set;Lnet/minecraft/world/level/levelgen/NoiseSettings;)Lnet/minecraft/world/level/chunk/ChunkAccess;", require = 0)
	private ChunkAccess nicecontrolcenter$terrain(ChunkAccess chunk, Blender blender, RandomState random, StructureManager structures, WorldGenRegion region,
			Set<Holder<Biome>> possible, NoiseSettings settings, Operation<ChunkAccess> original) {
		if (!WorldgenTracker.enabled()) return original.call(chunk, blender, random, structures, region, possible, settings);
		WorldgenTracker.enter();
		try {
			return original.call(chunk, blender, random, structures, region, possible, settings);
		} finally {
			WorldgenTracker.exitStageAlone(WorldgenTracker.STAGE_TERRAIN_SURFACE);
		}
	}

	@WrapMethod(method = "generateCarvingMask", require = 0)
	private CarvingMask nicecontrolcenter$carvers(ChunkAccess chunk, Blender blender, RandomState random, WorldGenRegion region, NoiseBiomeResolver biomes,
			LevelHeightAccessor height, VerticalAnchor.Context anchors, Operation<CarvingMask> original) {
		if (!WorldgenTracker.enabled()) return original.call(chunk, blender, random, region, biomes, height, anchors);
		WorldgenTracker.enter();
		try {
			return original.call(chunk, blender, random, region, biomes, height, anchors);
		} finally {
			WorldgenTracker.exitStage(WorldgenTracker.STAGE_CARVERS);
		}
	}
}
