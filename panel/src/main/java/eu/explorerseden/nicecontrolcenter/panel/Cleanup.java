package eu.explorerseden.nicecontrolcenter.panel;

import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.function.Supplier;
import java.util.stream.Stream;
import java.util.zip.ZipEntry;
import java.util.zip.ZipFile;
import java.util.zip.ZipInputStream;

/**
 * Server → Clean up: finds what can go. Nothing is removed here; the page lists it, the admin ticks what goes, and
 * it goes to the trash (ServerFiles.trash). Kinds: leftovers of removed mods (config files and folders, folders in the
 * server folder no installed mod is named like), turned-off mods and packs (.disabled), old update files (the mod's
 * Updates backups, unused server launchers, the panel's update leftovers), the file editor's .bak copies and dimensions
 * no mod or data pack defines or mentions any more.
 */
public final class Cleanup {
	/** forget: dimension ids taken out of world_gen_settings.dat when this item goes. */
	public record Item(String kind, String path, long size, long time, String note, List<String> forget) {
	}

	/** Server folder entries that are Minecraft's, Fabric's, the panel's or the mod's own. */
	private static final Set<String> ROOT_KEEP = Set.of("config", "mods", "logs", "crash-reports", "debug", "libraries", "versions", "nicecontrolcenter",
			"world", "resourcepacks", "datapacks", "backups", "scripts", "defaultconfigs", "kubejs", "local", "cache");
	/** Config names that belong to Fabric or the server itself, whatever is installed. */
	private static final List<String> CONFIG_KEEP = List.of("fabric", "nicecontrolcenter", "nice-control-center", "jvm", "log4j", "minecraft");
	private static final List<String> SIDES = List.of("-client", "_client", "-server", "_server", "-common", "_common", "-mixins", ".mixins", "-mixin", ".mixin");
	private static final java.util.regex.Pattern LAUNCHER = java.util.regex.Pattern.compile("fabric-server-mc\\..+-launcher\\..+\\.jar");

	private final ServerFiles files;
	private final Supplier<String> serverJar;
	private final Supplier<Boolean> updateRunning;
	private volatile java.util.Map<String, Item> lastScan = java.util.Map.of();

	public Cleanup(ServerFiles files, Supplier<String> serverJar, Supplier<Boolean> updateRunning) {
		this.files = files;
		this.serverJar = serverJar;
		this.updateRunning = updateRunning;
	}

	public List<Item> scan() {
		Path root = files.root();
		List<Item> out = new ArrayList<>();
		Set<String> mods = modKeys(root.resolve("mods"));
		leftovers(root, mods, out);
		disabled(root.resolve("mods"), out);
		disabled(root.resolve(files.worldFolder()).resolve("datapacks"), out);
		updates(root, out);
		baks(root, out);
		// World data nothing mentions any more; one search through mods and packs for all of it. Not without readable
		// mods or while a Minecraft update has files moved aside: everything would look unmentioned.
		if (mods.isEmpty() || updateRunning.get()) {
			lastScan = index(out);
			return out;
		}
		Set<String> probe = new HashSet<>();
		dimensions(root, mods, probe, null, out);
		worldData(root, mods, probe, null, out);
		Set<String> hit = probe.isEmpty() ? Set.of() : mentioned(root, root.resolve(files.worldFolder()).normalize(), probe);
		dimensions(root, mods, probe, hit, out);
		worldData(root, mods, probe, hit, out);
		lastScan = index(out);
		return out;
	}

	private static java.util.Map<String, Item> index(List<Item> items) {
		java.util.Map<String, Item> paths = new java.util.HashMap<>();
		for (Item i : items) paths.put(i.path(), i);
		return paths;
	}

	/** Only what the last scan listed can be trashed from this page. */
	public boolean listed(String path) {
		return lastScan.containsKey(path);
	}

	/** The dimension entries to take out of the world settings along with this path, if any. */
	public List<String> forgets(String path) {
		Item i = lastScan.get(path);
		return i == null ? List.of() : i.forget();
	}

	// ── Leftovers of removed mods ───────────────────────────────────────────

	private void leftovers(Path root, Set<String> mods, List<Item> out) {
		if (mods.isEmpty()) return; // Nothing readable in mods/: everything would look like a leftover.
		try (Stream<Path> list = Files.list(root.resolve("config"))) {
			for (Path p : list.sorted().toList()) {
				String name = p.getFileName().toString();
				if (name.startsWith(".") || name.endsWith(".bak") || keepConfig(name) || usedBy(key(name), mods)) continue;
				out.add(item("leftover", p, "No installed mod is named like it"));
			}
		} catch (IOException e) {
			// No config folder.
		}
		try (Stream<Path> list = Files.list(root)) {
			for (Path p : list.sorted().toList()) {
				String name = p.getFileName().toString();
				if (!Files.isDirectory(p) || name.startsWith(".") || ROOT_KEEP.contains(name.toLowerCase(Locale.ROOT)) || name.equals(files.worldFolder())) continue;
				if (Files.exists(p.resolve("level.dat")) || usedBy(key(name), mods)) continue;
				out.add(item("leftover", p, "Folder in the server folder no installed mod is named like"));
			}
		} catch (IOException e) {
			// Unreadable.
		}
	}

	private static boolean keepConfig(String name) {
		String n = name.toLowerCase(Locale.ROOT);
		for (String k : CONFIG_KEEP) if (n.startsWith(k)) return true;
		return false;
	}

	/** "DistantHorizons.toml" → "distanthorizons", "armorposer-common.toml" → "armorposer". */
	static String key(String name) {
		String n = name.toLowerCase(Locale.ROOT);
		for (String ext : List.of(".json5", ".json", ".toml", ".properties", ".yml", ".yaml", ".cfg", ".conf", ".txt", ".ini", ".snbt", ".nbt", ".dat")) {
			if (n.endsWith(ext)) {
				n = n.substring(0, n.length() - ext.length());
				break;
			}
		}
		for (String side : SIDES) if (n.endsWith(side)) n = n.substring(0, n.length() - side.length());
		return n.replaceAll("[^a-z0-9]", "");
	}

	/** Matched loosely, so a config is only called a leftover when nothing installed could be its mod. */
	static boolean usedBy(String key, Set<String> mods) {
		if (key.length() < 3) return true;
		for (String m : mods) {
			if (m.length() < 3) continue;
			if (key.startsWith(m) || m.startsWith(key) || (m.length() >= 5 && key.contains(m)) || (key.length() >= 5 && m.contains(key))) return true;
		}
		return false;
	}

	/** Ids and names of the installed mods, nested ones included, plus what they "provide". */
	/** Mods, turned-off ones too: a mod turned off for now (no build for a new Minecraft yet) still owns its data. */
	private static boolean modFile(Path f) {
		String n = f.getFileName().toString();
		return n.endsWith(".jar") || n.endsWith(".jar.disabled");
	}

	static Set<String> modKeys(Path modsDir) {
		Set<String> keys = new HashSet<>();
		try (Stream<Path> list = Files.list(modsDir)) {
			for (Path jar : list.filter(Cleanup::modFile).toList()) {
				try (ZipFile zip = new ZipFile(jar.toFile())) {
					readMod(zip.getEntry("fabric.mod.json") == null ? null : zip.getInputStream(zip.getEntry("fabric.mod.json")).readAllBytes(), keys);
					for (ZipEntry e : java.util.Collections.list(zip.entries())) {
						if (e.getName().startsWith("META-INF/jars/") && e.getName().endsWith(".jar")) nested(zip.getInputStream(e), keys, 0);
					}
				} catch (IOException | RuntimeException e) {
					// Not a readable jar.
				}
				keys.add(key(jar.getFileName().toString().replaceFirst("\\.disabled$", "").replaceAll("[-_+]?(mc)?[0-9][0-9.]*.*$", "")));
			}
		} catch (IOException e) {
			// No mods folder.
		}
		keys.remove("");
		return keys;
	}

	private static void nested(InputStream in, Set<String> keys, int depth) throws IOException {
		if (depth > 3) return;
		byte[] jar = in.readAllBytes();
		try (ZipInputStream zip = new ZipInputStream(new ByteArrayInputStream(jar))) {
			for (ZipEntry e; (e = zip.getNextEntry()) != null; ) {
				if (e.getName().equals("fabric.mod.json")) readMod(zip.readAllBytes(), keys);
				else if (e.getName().startsWith("META-INF/jars/") && e.getName().endsWith(".jar")) nested(new ByteArrayInputStream(zip.readAllBytes()), keys, depth + 1);
			}
		}
	}

	private static void readMod(byte[] json, Set<String> keys) {
		if (json == null) return;
		try {
			JsonObject o = JsonParser.parseString(new String(json, StandardCharsets.UTF_8)).getAsJsonObject();
			add(o.get("id"), keys);
			add(o.get("name"), keys);
			if (o.has("id") && o.get("id").getAsString().startsWith("mr_")) keys.add(key(o.get("id").getAsString().substring(3)));
			if (o.has("provides") && o.get("provides").isJsonArray()) for (JsonElement p : o.getAsJsonArray("provides")) add(p, keys);
		} catch (RuntimeException e) {
			// Broken fabric.mod.json.
		}
	}

	private static void add(JsonElement e, Set<String> keys) {
		if (e != null && e.isJsonPrimitive()) keys.add(key(e.getAsString()));
	}

	// ── Turned-off files, old update files, .bak ─────────────────────────────

	private void disabled(Path dir, List<Item> out) {
		try (Stream<Path> list = Files.list(dir)) {
			for (Path p : list.sorted().toList()) {
				if (p.getFileName().toString().endsWith(".disabled")) out.add(item("disabled", p, "Turned off; Minecraft doesn't load it"));
			}
		} catch (IOException e) {
			// Folder missing.
		}
	}

	private void updates(Path root, List<Item> out) {
		// The mod's Updates keeps replaced files per update for /ncc updates rollback.
		Path backups = root.resolve("nicecontrolcenter").resolve("updates").resolve("backup");
		try (Stream<Path> list = Files.list(backups)) {
			List<Path> batches = list.filter(Files::isDirectory).sorted().toList();
			for (int i = 0; i < batches.size(); i++) {
				out.add(item("updates", batches.get(i), i == batches.size() - 1
						? "Files the mod's Updates replaced; the newest set, used by /ncc updates rollback"
						: "Files the mod's Updates replaced (for /ncc updates rollback)"));
			}
		} catch (IOException e) {
			// None.
		}
		// Server launchers of versions the server doesn't use any more.
		// Only when the set server jar is really there: otherwise the launcher in use isn't known.
		String current = serverJar.get();
		if (current != null && !current.isBlank() && Files.isRegularFile(root.resolve(current))) try (Stream<Path> list = Files.list(root)) {
			for (Path p : list.sorted().toList()) {
				String name = p.getFileName().toString();
				if (Files.isRegularFile(p) && LAUNCHER.matcher(name).matches() && !name.equals(current)) out.add(item("updates", p, "Server launcher not in use"));
			}
		} catch (IOException e) {
			// Unreadable.
		}
		// The panel's own update leftovers, when no update is going on.
		if (!updateRunning.get()) {
			for (String name : List.of("update", "update-old")) {
				Path p = root.resolve(ServerFiles.TMP).resolve(name);
				if (Files.isDirectory(p)) out.add(item("updates", p, "Left from a finished Minecraft version update"));
			}
		}
	}

	private void baks(Path root, List<Item> out) {
		for (String dir : List.of("config", ".")) {
			Path start = root.resolve(dir).normalize();
			int depth = dir.equals(".") ? 1 : 8;
			try {
				Files.walkFileTree(start, java.util.EnumSet.noneOf(java.nio.file.FileVisitOption.class), depth, new SimpleFileVisitor<>() {
					@Override
					public FileVisitResult preVisitDirectory(Path d, BasicFileAttributes attrs) {
						return d.getFileName() != null && d.getFileName().toString().startsWith(".") && !d.equals(start) ? FileVisitResult.SKIP_SUBTREE : FileVisitResult.CONTINUE;
					}

					@Override
					public FileVisitResult visitFile(Path f, BasicFileAttributes attrs) {
						if (attrs.isRegularFile() && f.getFileName().toString().endsWith(".bak")) out.add(item("bak", f, "Earlier version kept by the file editor"));
						return FileVisitResult.CONTINUE;
					}

					@Override
					public FileVisitResult visitFileFailed(Path f, IOException e) {
						return FileVisitResult.CONTINUE;
					}
				});
			} catch (IOException e) {
				// Unreadable.
			}
		}
	}

	// ── Dimensions the server no longer has ─────────────────────────────────

	/** When the last start's dimension list was written, 0 without one (mod older than 1.119.0 or never started). */
	public long dimensionsListed() {
		JsonObject list = dimensionList(files.root());
		return list != null && list.has("time") ? list.get("time").getAsLong() : 0;
	}

	private static JsonObject dimensionList(Path root) {
		try {
			return JsonParser.parseString(Files.readString(root.resolve("nicecontrolcenter").resolve("dimensions.json"))).getAsJsonObject();
		} catch (IOException | RuntimeException e) {
			return null;
		}
	}

	private static final Set<String> VANILLA_DIMENSIONS = Set.of("minecraft:overworld", "minecraft:the_nether", "minecraft:the_end");
	private static final java.util.regex.Pattern DIMENSION_FILE = java.util.regex.Pattern.compile("(?:^|/)data/([^/]+)/dimension/(.+)\\.json$");

	/**
	 * A dimension can go when nothing mentions it: no mod or data pack defines it (data/ns/dimension/path.json), no file
	 * in a mod jar or data pack holds its id, and no installed mod has its namespace as id (it could make it in code).
	 * Loaded at the last start without the world settings keeping it means something makes it: left alone too.
	 */
	private void dimensions(Path root, Set<String> mods, Set<String> probe, Set<String> hit, List<Item> out) {
		Path world = root.resolve(files.worldFolder()).normalize();
		Path dimensionsDir = world.resolve("dimensions");
		java.util.Map<String, Path> onDisk = new java.util.LinkedHashMap<>();
		dimensionFolders(dimensionsDir, dimensionsDir, onDisk);
		Set<String> stored = storedDimensions(world);
		Set<String> candidates = new java.util.LinkedHashSet<>(onDisk.keySet());
		candidates.addAll(stored);
		candidates.removeAll(VANILLA_DIMENSIONS);
		candidates.removeIf(id -> usedBy(key(namespace(id)), mods));
		Set<String> loaded = loadedDimensions(root, world);
		candidates.removeIf(id -> loaded.contains(id) && !stored.contains(id));
		if (hit == null) {
			probe.addAll(candidates);
			return;
		}
		candidates.removeAll(hit);
		if (candidates.isEmpty()) return;
		// A whole namespace folder when none of its dimensions is needed.
		java.util.Map<String, List<String>> byNamespace = new java.util.TreeMap<>();
		for (String id : candidates) byNamespace.computeIfAbsent(namespace(id), k -> new ArrayList<>()).add(id);
		for (java.util.Map.Entry<String, List<String>> e : byNamespace.entrySet()) {
			String ns = e.getKey();
			List<String> ids = e.getValue();
			List<String> forget = ids.stream().filter(stored::contains).toList();
			boolean wholeNamespace = onDisk.keySet().stream().filter(id -> namespace(id).equals(ns)).allMatch(ids::contains)
					&& Files.isDirectory(dimensionsDir.resolve(ns));
			if (wholeNamespace) {
				out.add(withForget(item("dimension", dimensionsDir.resolve(ns), dimensionNote(ns + " (" + String.join(", ", ids) + ")", !forget.isEmpty())), forget));
				continue;
			}
			for (String id : ids) {
				Path folder = onDisk.getOrDefault(id, dimensionsDir.resolve(ns).resolve(id.substring(id.indexOf(':') + 1)));
				out.add(withForget(item("dimension", folder, dimensionNote(id, stored.contains(id))), stored.contains(id) ? List.of(id) : List.of()));
			}
		}
	}

	private static String dimensionNote(String what, boolean stored) {
		return what + ": no mod or data pack defines or mentions it" + (stored ? "; the world settings still list it, so it comes out of world_gen_settings.dat too (a copy goes to the trash)" : "")
				+ ". Chunks, entities, POI, saved data and Distant Horizons data";
	}

	private static String namespace(String id) {
		int colon = id.indexOf(':');
		return colon < 0 ? "minecraft" : id.substring(0, colon);
	}

	/** dimensions/ns/a/b holding region, entities, poi or data → ns:a/b. */
	private static void dimensionFolders(Path base, Path dir, java.util.Map<String, Path> out) {
		try (Stream<Path> list = Files.list(dir)) {
			for (Path p : list.filter(Files::isDirectory).sorted().toList()) {
				Path rel = base.relativize(p);
				if (rel.getNameCount() >= 2 && List.of("region", "entities", "poi", "data").stream().anyMatch(n -> Files.isDirectory(p.resolve(n)))) {
					out.put(rel.getName(0) + ":" + rel.subpath(1, rel.getNameCount()).toString().replace('\\', '/'), p.normalize());
				} else if (rel.getNameCount() < 6) {
					dimensionFolders(base, p, out);
				}
			}
		} catch (IOException e) {
			// No dimensions folder.
		}
	}

	/** The ids the last start loaded (the mod's list), when it is about this world. */
	private static Set<String> loadedDimensions(Path root, Path world) {
		JsonObject list = dimensionList(root);
		Set<String> ids = new HashSet<>();
		if (list == null || !list.has("dimensions") || !list.has("world") || !root.resolve(list.get("world").getAsString()).normalize().equals(world)) return ids;
		for (JsonElement e : list.getAsJsonArray("dimensions")) {
			JsonObject d = e.getAsJsonObject();
			if (d.has("id")) ids.add(d.get("id").getAsString());
		}
		return ids;
	}

	// ── Scoreboard, command storage, saved data, level.dat's pack list ─────────

	/** Paths of the items below: the file, # and what in it goes. */
	private static final String SCOREBOARD = "data/minecraft/scoreboard.dat";

	@SuppressWarnings("unchecked")
	private void worldData(Path root, Set<String> mods, Set<String> probe, Set<String> hit, List<Item> out) {
		Path world = root.resolve(files.worldFolder()).normalize();
		// Scoreboard objectives (teams stay: they are often made by hand for colours).
		Path scoreFile = world.resolve(SCOREBOARD);
		List<String> objectives = new ArrayList<>();
		java.util.Map<String, Integer> scores = new java.util.HashMap<>();
		try {
			if (Files.isRegularFile(scoreFile)) {
				java.util.Map<String, Nbt.Tag> data = Nbt.read(scoreFile).tag().compound().get("data").compound();
				for (Object o : list(data, "Objectives")) {
					Nbt.Tag name = ((java.util.Map<String, Nbt.Tag>) o).get("Name");
					if (name != null) objectives.add((String) name.value());
				}
				for (Object o : list(data, "PlayerScores")) {
					Nbt.Tag obj = ((java.util.Map<String, Nbt.Tag>) o).get("Objective");
					if (obj != null) scores.merge((String) obj.value(), 1, Integer::sum);
				}
			}
		} catch (IOException | RuntimeException e) {
			// Unreadable: left alone.
			objectives.clear();
		}
		// Command storage: data/<ns>/command_storage.dat, one entry per storage id.
		java.util.Map<Path, List<String>> storage = new java.util.TreeMap<>();
		// Saved data of namespaces nothing installed uses: data/<ns>/ here and in each dimension.
		List<Path> dataFolders = new ArrayList<>();
		List<Path> dataRoots = new ArrayList<>(List.of(world.resolve("data")));
		java.util.Map<String, Path> dims = new java.util.LinkedHashMap<>();
		dimensionFolders(world.resolve("dimensions"), world.resolve("dimensions"), dims);
		for (Path d : dims.values()) dataRoots.add(d.resolve("data"));
		for (Path dataRoot : dataRoots) {
			try (Stream<Path> list = Files.list(dataRoot)) {
				for (Path ns : list.filter(Files::isDirectory).sorted().toList()) {
					String name = ns.getFileName().toString();
					if (name.equals("minecraft")) continue;
					Path cs = ns.resolve("command_storage.dat");
					if (Files.isRegularFile(cs)) {
						try {
							java.util.Map<String, Nbt.Tag> contents = Nbt.read(cs).tag().compound().get("data").compound().get("contents").compound();
							storage.put(cs, contents.keySet().stream().map(k -> name + ":" + k).toList());
						} catch (IOException | RuntimeException e) {
							// Unreadable: left alone.
						}
					}
					boolean more;
					try (Stream<Path> inside = Files.list(ns)) {
						more = inside.anyMatch(f -> !f.getFileName().toString().equals("command_storage.dat"));
					}
					if (more && !usedBy(key(name), mods)) dataFolders.add(ns);
				}
			} catch (IOException e) {
				// No data folder.
			}
		}
		// level.dat's list of data packs: files that are gone, and packs of mods that are gone (ns:name).
		Path levelDat = world.resolve("level.dat");
		List<String> packFilesGone = new ArrayList<>();
		List<String> packIds = new ArrayList<>();
		try {
			if (Files.isRegularFile(levelDat)) {
				java.util.Map<String, Nbt.Tag> packs = Nbt.read(levelDat).tag().compound().get("Data").compound().get("DataPacks").compound();
				for (String key : List.of("Enabled", "Disabled")) {
					for (Object o : list(packs, key)) {
						String id = (String) o;
						if (id.startsWith("file/")) {
							if (!Files.exists(world.resolve("datapacks").resolve(id.substring(5)))) packFilesGone.add(id);
						} else if (id.contains(":") && !usedBy(key(namespace(id)), mods)) {
							packIds.add(id);
						}
					}
				}
			}
		} catch (IOException | RuntimeException e) {
			// Unreadable: left alone.
		}
		if (hit == null) {
			probe.addAll(objectives);
			storage.values().forEach(probe::addAll);
			for (Path f : dataFolders) probe.add(f.getFileName() + ":");
			probe.addAll(packIds);
			return;
		}
		String world0 = files.rel(world);
		for (String o : objectives) {
			if (hit.contains(o)) continue;
			int n = scores.getOrDefault(o, 0);
			out.add(edit("scoreboard", scoreFile, o, "Objective " + o + " with " + n + (n == 1 ? " score" : " scores")
					+ ": no mod, data pack or config mentions it. Made by hand with /scoreboard? Then keep it"));
		}
		for (java.util.Map.Entry<Path, List<String>> e : storage.entrySet()) {
			List<String> gone = e.getValue().stream().filter(id -> !hit.contains(id)).toList();
			if (gone.isEmpty()) continue;
			if (gone.size() == e.getValue().size()) {
				Path ns = e.getKey().getParent();
				boolean alone;
				try (Stream<Path> inside = Files.list(ns)) {
					alone = inside.count() == 1;
				} catch (IOException ex) {
					alone = false;
				}
				out.add(item("storage", alone ? ns : e.getKey(), String.join(", ", gone) + ": no mod, data pack or config mentions " + (gone.size() == 1 ? "it" : "them") + " (the whole file)"));
			} else {
				for (String id : gone) out.add(edit("storage", e.getKey(), id, id + ": no mod, data pack or config mentions it"));
			}
		}
		for (Path f : dataFolders) {
			if (hit.contains(f.getFileName() + ":")) continue;
			out.add(item("savedata", f, "Saved data of " + f.getFileName() + ": no installed mod has that name and nothing mentions it"));
		}
		for (String id : packFilesGone) out.add(edit("packlist", levelDat, id, id + ": listed in level.dat, but the file isn't in " + world0 + "/datapacks any more"));
		for (String id : packIds) {
			if (!hit.contains(id)) out.add(edit("packlist", levelDat, id, id + ": listed in level.dat, but no installed mod brings it"));
		}
	}

	@SuppressWarnings("unchecked")
	private static List<Object> list(java.util.Map<String, Nbt.Tag> map, String key) {
		Nbt.Tag t = map == null ? null : map.get(key);
		return t != null && t.type() == 9 ? ((Nbt.ListTag) t.value()).items() : List.of();
	}

	/** An entry inside a file: size -1, the path is file#entry. */
	private Item edit(String kind, Path file, String entry, String note) {
		long time = 0;
		try {
			time = Files.getLastModifiedTime(file).toMillis();
		} catch (IOException e) {
			// Shown without.
		}
		return new Item(kind, files.rel(file) + "#" + entry, -1, time, note, List.of());
	}

	/** True for a file#entry path of the last scan. */
	public boolean isEdit(String path) {
		Item i = lastScan.get(path);
		return i != null && i.size() < 0;
	}

	/**
	 * Takes the chosen entries out of their files, one write per file, a copy of each file as it was to the trash first.
	 * Returns the paths done.
	 */
	public List<String> applyEdits(List<String> paths, List<String> failed) {
		java.util.Map<String, List<String>> byFile = new java.util.LinkedHashMap<>();
		for (String p : paths) {
			int hash = p.indexOf('#');
			if (hash > 0 && isEdit(p)) byFile.computeIfAbsent(p.substring(0, hash), k -> new ArrayList<>()).add(p);
		}
		List<String> done = new ArrayList<>();
		for (java.util.Map.Entry<String, List<String>> e : byFile.entrySet()) {
			try {
				if (applyEdits(e.getKey(), e.getValue())) done.addAll(e.getValue());
			} catch (IOException | RuntimeException ex) {
				for (String p : e.getValue()) failed.add(p + " (" + (ex.getMessage() == null ? ex.toString() : ex.getMessage()) + ")");
			}
		}
		return done;
	}

	@SuppressWarnings("unchecked")
	private boolean applyEdits(String rel, List<String> chosen) throws IOException {
		Path file = files.resolve(rel);
		files.checkWritable(file);
		Nbt.Root root = Nbt.read(file);
		Set<String> entries = new HashSet<>();
		String kind = lastScan.get(chosen.get(0)).kind();
		for (String p : chosen) entries.add(p.substring(p.indexOf('#') + 1));
		java.util.Map<String, Nbt.Tag> top = root.tag().compound();
		switch (kind) {
			case "scoreboard" -> {
				java.util.Map<String, Nbt.Tag> data = top.get("data").compound();
				list(data, "Objectives").removeIf(o -> entries.contains(((java.util.Map<String, Nbt.Tag>) o).get("Name").value()));
				list(data, "PlayerScores").removeIf(o -> {
					Nbt.Tag obj = ((java.util.Map<String, Nbt.Tag>) o).get("Objective");
					return obj != null && entries.contains(obj.value());
				});
				Nbt.Tag slots = data.get("DisplaySlots");
				if (slots != null && slots.compound() != null) slots.compound().values().removeIf(t -> entries.contains(t.value()));
			}
			case "storage" -> {
				java.util.Map<String, Nbt.Tag> contents = top.get("data").compound().get("contents").compound();
				for (String id : entries) contents.remove(id.substring(id.indexOf(':') + 1));
			}
			case "packlist" -> {
				java.util.Map<String, Nbt.Tag> packs = top.get("Data").compound().get("DataPacks").compound();
				list(packs, "Enabled").removeIf(entries::contains);
				list(packs, "Disabled").removeIf(entries::contains);
			}
			default -> {
				return false;
			}
		}
		Path copy = file.resolveSibling(file.getFileName() + ".before-cleanup-" + System.currentTimeMillis());
		Files.copy(file, copy);
		files.trash(copy);
		Nbt.write(file, root);
		return true;
	}

	private static Item withForget(Item i, List<String> forget) {
		return new Item(i.kind(), i.path(), i.size(), i.time(), i.note(), forget);
	}

	private static Path settingsFile(Path world) {
		return world.resolve("data").resolve("minecraft").resolve("world_gen_settings.dat");
	}

	/** The dimension ids in world_gen_settings.dat (26.x; older worlds move theirs there from level.dat on the first start). */
	private static Set<String> storedDimensions(Path world) {
		Path file = settingsFile(world);
		if (!Files.isRegularFile(file)) return Set.of();
		try {
			java.util.Map<String, Nbt.Tag> dims = dimensionsTag(Nbt.read(file));
			return dims == null ? Set.of() : new java.util.LinkedHashSet<>(dims.keySet());
		} catch (IOException | RuntimeException e) {
			return Set.of();
		}
	}

	private static java.util.Map<String, Nbt.Tag> dimensionsTag(Nbt.Root root) {
		java.util.Map<String, Nbt.Tag> top = root.tag().compound();
		Nbt.Tag data = top == null ? null : top.get("data");
		java.util.Map<String, Nbt.Tag> d = data == null ? null : data.compound();
		Nbt.Tag dims = d == null ? null : d.get("dimensions");
		return dims == null ? null : dims.compound();
	}

	/** Takes dimension ids out of world_gen_settings.dat; a copy of the file as it was goes to the trash first. */
	public void forget(List<String> ids) throws IOException {
		Path file = settingsFile(files.root().resolve(files.worldFolder()));
		files.checkWritable(file);
		Nbt.Root root = Nbt.read(file);
		java.util.Map<String, Nbt.Tag> dims = dimensionsTag(root);
		if (dims == null || !ids.stream().anyMatch(dims::containsKey)) return;
		Path copy = file.resolveSibling("world_gen_settings.dat.before-cleanup-" + System.currentTimeMillis());
		Files.copy(file, copy);
		files.trash(copy);
		ids.forEach(dims::remove);
		Nbt.write(file, root);
	}

	/** Skipped when looking for mentions: pictures, sounds, structures, fonts. */
	private static final List<String> MEDIA = List.of(".png", ".jpg", ".jpeg", ".gif", ".ogg", ".wav", ".mp3", ".nbt", ".ttf", ".otf", ".bin", ".psd",
			".so", ".dll", ".dylib", ".jnilib", ".exe");

	/** The ids a mod (nested jars and built-in packs included) or a data pack of the world defines or holds as text. */
	private static Set<String> mentioned(Path root, Path world, Set<String> ids) {
		Set<String> hit = new HashSet<>();
		try (Stream<Path> list = Files.list(root.resolve("mods"))) {
			for (Path jar : list.filter(Cleanup::modFile).toList()) {
				try (InputStream in = Files.newInputStream(jar)) {
					mentionedIn(in, ids, hit, 0);
				} catch (IOException | RuntimeException e) {
					// Not a readable jar.
				}
			}
		} catch (IOException e) {
			// No mods folder.
		}
		// Mods' settings and the world's own json files (Nice Control Center's data among them) count too.
		textMentions(root.resolve("config"), 6, ids, hit);
		textMentions(world, 1, ids, hit);
		try (Stream<Path> list = Files.list(world.resolve("datapacks"))) {
			for (Path pack : list.toList()) {
				String name = pack.getFileName().toString();
				if (Files.isDirectory(pack)) {
					try (Stream<Path> walk = Files.walk(pack, 16)) {
						for (Path f : walk.filter(Files::isRegularFile).toList()) {
							String rel = pack.relativize(f).toString().replace('\\', '/');
							defines(rel, ids, hit);
							if (!media(rel) && Files.size(f) < (64 << 20)) holds(Files.readAllBytes(f), ids, hit);
						}
					}
				} else if (name.endsWith(".zip") || name.endsWith(".jar") || name.endsWith(".zip.disabled")) {
					try (InputStream in = Files.newInputStream(pack)) {
						mentionedIn(in, ids, hit, 0);
					} catch (IOException | RuntimeException e) {
						// Not a readable zip.
					}
				}
			}
		} catch (IOException e) {
			// No data packs.
		}
		return hit;
	}

	private static void textMentions(Path dir, int depth, Set<String> ids, Set<String> hit) {
		try (Stream<Path> walk = Files.walk(dir, depth)) {
			for (Path f : walk.filter(Files::isRegularFile).toList()) {
				String n = f.getFileName().toString().toLowerCase(Locale.ROOT);
				if (media(n) || n.endsWith(".dat") || n.endsWith(".mca") || n.endsWith(".sqlite") || n.endsWith(".jar") || n.endsWith(".zip")) continue;
				if (Files.size(f) < (16 << 20)) holds(Files.readAllBytes(f), ids, hit);
			}
		} catch (IOException e) {
			// Missing or unreadable.
		}
	}

	private static void mentionedIn(InputStream raw, Set<String> ids, Set<String> hit, int depth) throws IOException {
		if (depth > 3 || hit.containsAll(ids)) return;
		ZipInputStream zip = new ZipInputStream(new java.io.BufferedInputStream(raw));
		for (ZipEntry e; (e = zip.getNextEntry()) != null; ) {
			String name = e.getName();
			if (e.isDirectory()) continue;
			defines(name, ids, hit);
			if (name.endsWith(".jar") || name.endsWith(".zip")) mentionedIn(new ByteArrayInputStream(zip.readAllBytes()), ids, hit, depth + 1);
			else if (!media(name)) holds(zip.readAllBytes(), ids, hit);
		}
	}

	private static boolean media(String name) {
		String n = name.toLowerCase(Locale.ROOT);
		for (String ext : MEDIA) if (n.endsWith(ext)) return true;
		return false;
	}

	/** data/ns/dimension/path.json, also inside a mod's built-in packs. */
	private static void defines(String name, Set<String> ids, Set<String> hit) {
		java.util.regex.Matcher m = DIMENSION_FILE.matcher(name);
		if (m.find() && ids.contains(m.group(1) + ":" + m.group(2))) hit.add(m.group(1) + ":" + m.group(2));
	}

	/** The id written out anywhere in the file (class files keep strings as plain text). */
	private static void holds(byte[] bytes, Set<String> ids, Set<String> hit) {
		String text = new String(bytes, StandardCharsets.ISO_8859_1);
		for (String id : ids) if (!hit.contains(id) && text.contains(id)) hit.add(id);
	}

	private Item item(String kind, Path p, String note) {
		long size = 0;
		long time = 0;
		try {
			time = Files.getLastModifiedTime(p).toMillis();
			size = Files.isDirectory(p) ? folderSize(p) : Files.size(p);
		} catch (IOException e) {
			// Shown without.
		}
		return new Item(kind, files.rel(p), size, time, note, List.of());
	}

	private static long folderSize(Path dir) throws IOException {
		try (Stream<Path> walk = Files.walk(dir)) {
			return walk.filter(Files::isRegularFile).mapToLong(f -> {
				try {
					return Files.size(f);
				} catch (IOException e) {
					return 0;
				}
			}).sum();
		}
	}
}
