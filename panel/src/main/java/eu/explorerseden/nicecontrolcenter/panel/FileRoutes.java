package eu.explorerseden.nicecontrolcenter.panel;

import com.google.gson.JsonObject;
import eu.explorerseden.nicecontrolcenter.Json;
import io.javalin.http.Context;
import io.javalin.http.HttpStatus;
import io.javalin.http.UploadedFile;
import io.javalin.router.JavalinDefaultRoutingApi;

import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.io.PipedInputStream;
import java.io.PipedOutputStream;
import java.nio.file.FileVisitResult;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.SimpleFileVisitor;
import java.nio.file.attribute.BasicFileAttributes;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

import static eu.explorerseden.nicecontrolcenter.panel.Web.*;

/** File explorer, config editor and log cleanup. */
final class FileRoutes {
	interface FileAction {
		void handle(Context ctx, Auth.Session me) throws Exception;
	}

	private final ServerFiles files;
	private final LogCleanup cleanup;
	private final Cleanup leftovers;
	private final Audit audit;
	private final Jobs jobs;

	FileRoutes(ServerFiles files, LogCleanup cleanup, Cleanup leftovers, Audit audit, Jobs jobs) {
		this.leftovers = leftovers;
		this.jobs = jobs;
		this.files = files;
		this.cleanup = cleanup;
		this.audit = audit;
	}

	/** files.read / files.write cover everything; files.config only config/. */
	private boolean allowed(Auth.Session me, Path p, boolean write) {
		if (me.can(write ? Permissions.FILES_WRITE : Permissions.FILES_READ)) return true;
		return me.can(Permissions.FILES_CONFIG) && p.startsWith(files.root().resolve("config"));
	}

	private Path path(Context ctx, Auth.Session me, String rel, boolean write) throws IOException {
		Path p = files.resolve(rel);
		if (!allowed(me, p, write)) throw new SecurityException("Your account isn't allowed to " + (write ? "change" : "see") + " " + files.rel(p) + ".");
		return p;
	}

	/** Any logged-in user; the action checks the path itself. Turns problems into readable errors. */
	private io.javalin.http.Handler action(FileAction action) {
		return guard(null, (ctx, me) -> {
			if (!me.can(Permissions.FILES_READ) && !me.can(Permissions.FILES_CONFIG)) {
				error(ctx, HttpStatus.FORBIDDEN, "Your account isn't allowed to use the files.");
				return;
			}
			try {
				action.handle(ctx, me);
			} catch (SecurityException e) {
				error(ctx, HttpStatus.FORBIDDEN, e.getMessage());
			} catch (java.nio.file.NoSuchFileException e) {
				error(ctx, HttpStatus.NOT_FOUND, "Not found: " + e.getMessage());
			} catch (java.nio.file.FileAlreadyExistsException e) {
				error(ctx, HttpStatus.CONFLICT, "Already exists: " + e.getMessage());
			} catch (IOException e) {
				error(ctx, HttpStatus.BAD_REQUEST, e.getMessage() == null ? e.toString() : e.getMessage());
			}
		});
	}

	void register(JavalinDefaultRoutingApi routes) {
		routes.get("/api/files/list", action((ctx, me) -> {
			String rel = ctx.queryParam("path");
			Path dir = files.resolve(rel);
			if (!me.can(Permissions.FILES_READ)) dir = path(ctx, me, rel == null || rel.isBlank() ? "config" : rel, false);
			Map<String, Object> out = new LinkedHashMap<>();
			out.put("path", files.rel(dir));
			out.put("entries", files.list(dir));
			out.put("world", files.worldFolder());
			json(ctx, out);
		}));

		routes.get("/api/files/read", action((ctx, me) -> {
			Path file = path(ctx, me, ctx.queryParam("path"), false);
			String text = files.readText(file);
			Map<String, Object> out = new LinkedHashMap<>();
			out.put("path", files.rel(file));
			out.put("size", Files.size(file));
			out.put("time", Files.getLastModifiedTime(file).toMillis());
			out.put("text", text);
			out.put("format", ConfigCheck.format(file.getFileName().toString()));
			out.put("flatJson", text != null && ConfigCheck.strictJsonObjectOfScalars(text));
			json(ctx, out);
		}));

		routes.post("/api/files/write", action((ctx, me) -> {
			JsonObject body = body(ctx);
			Path file = path(ctx, me, str(body, "path"), true);
			String text = str(body, "text");
			boolean force = Boolean.TRUE.equals(bool(body, "force"));
			ConfigCheck.Problem problem = ConfigCheck.check(file.getFileName().toString(), text);
			if (problem != null && !force) {
				json(ctx.status(HttpStatus.UNPROCESSABLE_CONTENT), Map.of("error", problem.message(), "line", problem.line(), "column", problem.column()));
				return;
			}
			String before = Files.isRegularFile(file) ? files.readText(file) : "";
			files.writeText(file, text, true);
			audit.log(me.name(), "files.edit", files.rel(file) + " (" + changeSummary(before, text) + ")" + (problem != null ? ", saved despite: " + problem.message() : ""),
					clientIp(ctx));
			json(ctx, Map.of("ok", true));
		}));

		routes.get("/api/files/download", action((ctx, me) -> {
			List<String> many = ctx.queryParams("paths");
			if (many.size() > 1) {
				// Several picked in one folder: one zip with each of them at its top.
				List<Path> picked = new ArrayList<>();
				for (String rel : many) picked.add(path(ctx, me, rel, false));
				Path base = picked.getFirst().getParent() == null ? files.root() : picked.getFirst().getParent();
				String name = (base.equals(files.root()) ? "server" : base.getFileName().toString()) + "-" + picked.size() + "-items.zip";
				audit.log(me.name(), "files.download", picked.size() + " items in " + files.rel(base) + "/ (as zip)", clientIp(ctx));
				ctx.header("Content-Disposition", "attachment; filename=\"" + name.replace("\"", "") + "\"");
				ctx.contentType("application/zip");
				ctx.result(zipStream(picked, base));
				return;
			}
			Path p = path(ctx, me, many.size() == 1 ? many.getFirst() : ctx.queryParam("path"), false);
			if (Files.isDirectory(p)) {
				String name = (p.equals(files.root()) ? "server" : p.getFileName().toString()) + ".zip";
				audit.log(me.name(), "files.download", files.rel(p) + "/ (as zip)", clientIp(ctx));
				ctx.header("Content-Disposition", "attachment; filename=\"" + name.replace("\"", "") + "\"");
				ctx.contentType("application/zip");
				ctx.result(zipStream(List.of(p), p.getParent() == null ? p : p.getParent()));
				return;
			}
			ctx.header("Content-Disposition", "attachment; filename=\"" + p.getFileName().toString().replace("\"", "") + "\"");
			// Sent as it is: compressing on the fly would write fewer bytes than the length promised (Jetty then fails the download).
			ctx.disableCompression();
			ctx.header("Content-Length", String.valueOf(Files.size(p)));
			ctx.contentType("application/octet-stream");
			ctx.result(Files.newInputStream(p));
		}));

		routes.post("/api/files/upload", action((ctx, me) -> {
			Path dir = path(ctx, me, ctx.queryParam("path"), true);
			if (!Files.isDirectory(dir)) throw new IOException("Upload into a folder.");
			boolean overwrite = "1".equals(ctx.queryParam("overwrite"));
			List<String> saved = new ArrayList<>();
			List<UploadedFile> uploads = ctx.uploadedFiles("files");
			// Dropped folders: each file's path inside the folder, in the same order as the files.
			List<String> paths = ctx.formParams("paths");
			for (int i = 0; i < uploads.size(); i++) {
				UploadedFile upload = uploads.get(i);
				String name = i < paths.size() && !paths.get(i).isBlank() ? paths.get(i) : upload.filename();
				try (InputStream in = upload.content()) {
					Path target = files.saveUpload(dir, name, in, overwrite);
					saved.add(files.rel(target));
				}
			}
			audit.log(me.name(), "files.upload", String.join(", ", saved), clientIp(ctx));
			json(ctx, Map.of("ok", true, "saved", saved));
		}));

		routes.post("/api/files/mkdir", action((ctx, me) -> {
			Path dir = path(ctx, me, str(body(ctx), "path"), true);
			files.mkdir(dir);
			audit.log(me.name(), "files.mkdir", files.rel(dir), clientIp(ctx));
			json(ctx, Map.of("ok", true));
		}));

		routes.post("/api/files/move", action((ctx, me) -> {
			JsonObject body = body(ctx);
			Path from = path(ctx, me, str(body, "from"), true);
			Path to = path(ctx, me, str(body, "to"), true);
			files.move(from, to);
			audit.log(me.name(), "files.move", files.rel(from) + " → " + files.rel(to), clientIp(ctx));
			json(ctx, Map.of("ok", true));
		}));

		routes.post("/api/files/copy", action((ctx, me) -> {
			JsonObject body = body(ctx);
			Path from = path(ctx, me, str(body, "from"), false);
			Path to = path(ctx, me, str(body, "to"), true);
			files.checkWritable(to);
			if (Files.exists(to)) throw new IOException(files.rel(to) + " already exists.");
			String ip = clientIp(ctx);
			Jobs.Job job = jobs.submit("copy", "Copying " + files.rel(from), me.name(), () -> {
				files.copy(from, to);
				audit.log(me.name(), "files.copy", files.rel(from) + " → " + files.rel(to), ip);
				return Map.of("to", files.rel(to));
			});
			json(ctx, Map.of("ok", true, "job", job.id));
		}));

		routes.post("/api/files/delete", action((ctx, me) -> {
			List<String> paths = strings(body(ctx), "paths");
			if (paths == null || paths.isEmpty()) throw new IOException("Nothing chosen.");
			List<Path> resolved = new ArrayList<>();
			for (String rel : paths) resolved.add(path(ctx, me, rel, true));
			List<String> trashed = new ArrayList<>();
			List<String> gone = new ArrayList<>();
			for (int i = 0; i < resolved.size(); i++) (files.trash(resolved.get(i)) ? trashed : gone).add(paths.get(i));
			if (!trashed.isEmpty()) audit.log(me.name(), "files.delete", String.join(", ", trashed) + " (to .panel-trash, kept 7 days)", clientIp(ctx));
			if (!gone.isEmpty()) audit.log(me.name(), "files.delete", String.join(", ", gone) + " (deleted for good)", clientIp(ctx));
			json(ctx, Map.of("ok", true, "deletedForGood", gone));
		}));

		routes.get("/api/files/trash", action((ctx, me) -> json(ctx, Map.of("bytes", files.trashSize()))));

		routes.post("/api/files/trash/empty", action((ctx, me) -> {
			if (!me.can(Permissions.FILES_WRITE)) throw new SecurityException("Your account isn't allowed to empty the trash.");
			long bytes = files.trashSize();
			files.emptyOldTrash(0);
			audit.log(me.name(), "files.trash", "emptied the trash (" + Backups.human(bytes) + ")", clientIp(ctx));
			json(ctx, Map.of("ok", true, "bytes", files.trashSize()));
		}));

		routes.post("/api/files/unzip", action((ctx, me) -> {
			Path zip = path(ctx, me, str(body(ctx), "path"), true);
			if (!Files.isRegularFile(zip)) throw new java.nio.file.NoSuchFileException(files.rel(zip));
			String ip = clientIp(ctx);
			Jobs.Job job = jobs.submit("unzip", "Unpacking " + files.rel(zip), me.name(), () -> {
				int count = files.unzip(zip, zip.getParent());
				audit.log(me.name(), "files.unzip", files.rel(zip) + " (" + count + " files)", ip);
				return Map.of("files", count);
			});
			json(ctx, Map.of("ok", true, "job", job.id));
		}));

		routes.post("/api/files/zip", action((ctx, me) -> {
			JsonObject body = body(ctx);
			List<String> paths = strings(body, "paths");
			if (paths == null || paths.isEmpty()) throw new IOException("Nothing chosen.");
			List<Path> resolved = new ArrayList<>();
			for (String rel : paths) resolved.add(path(ctx, me, rel, false));
			Path target = path(ctx, me, str(body, "to"), true);
			if (!target.getFileName().toString().endsWith(".zip")) target = target.resolveSibling(target.getFileName() + ".zip");
			files.checkWritable(target);
			if (Files.exists(target)) throw new IOException(files.rel(target) + " already exists.");
			Path into = target;
			String ip = clientIp(ctx);
			Jobs.Job job = jobs.submit("zip", "Packing " + files.rel(into), me.name(), () -> {
				Path part = into.resolveSibling(into.getFileName() + ".part");
				try (OutputStream out = Files.newOutputStream(part)) {
					files.zip(resolved, into.getParent(), out, part);
				} catch (IOException | RuntimeException e) {
					Files.deleteIfExists(part);
					throw e;
				}
				Files.move(part, into);
				audit.log(me.name(), "files.zip", String.join(", ", paths) + " → " + files.rel(into), ip);
				return Map.of("to", files.rel(into));
			});
			json(ctx, Map.of("ok", true, "job", job.id));
		}));

		// ── Config editor: every file in config/ with its format ──
		routes.get("/api/configs", action((ctx, me) -> {
			Path config = path(ctx, me, "config", false);
			List<Map<String, Object>> out = new ArrayList<>();
			if (Files.isDirectory(config)) {
				Files.walkFileTree(config, new SimpleFileVisitor<>() {
					@Override
					public FileVisitResult visitFile(Path file, BasicFileAttributes attrs) {
						String name = file.getFileName().toString();
						if (!attrs.isRegularFile() || name.endsWith(".bak") || name.startsWith(".")) return FileVisitResult.CONTINUE;
						Map<String, Object> m = new HashMap<>();
						m.put("path", files.rel(file));
						m.put("size", attrs.size());
						m.put("time", attrs.lastModifiedTime().toMillis());
						m.put("format", ConfigCheck.format(name));
						out.add(m);
						return FileVisitResult.CONTINUE;
					}
				});
			}
			out.sort((a, b) -> ((String) a.get("path")).compareToIgnoreCase((String) b.get("path")));
			json(ctx, Map.of("files", out));
		}));

		// ── Log cleanup ──
		routes.get("/api/cleanup", guard(Permissions.FILES_READ, (ctx, me) -> json(ctx, cleanup.view())));
		routes.post("/api/cleanup/settings", guard(Permissions.FILES_WRITE, (ctx, me) -> {
			LogCleanup.Settings next;
			try {
				next = Json.GSON.fromJson(ctx.body(), LogCleanup.Settings.class);
			} catch (RuntimeException e) {
				next = null;
			}
			if (next == null) {
				error(ctx, HttpStatus.BAD_REQUEST, "Unreadable settings");
				return;
			}
			String problem = cleanup.save(next);
			if (problem != null) {
				error(ctx, HttpStatus.BAD_REQUEST, problem);
				return;
			}
			audit.log(me.name(), "files.cleanup.settings", next.rules.stream().map(r -> r.folder + "/" + r.pattern + " > " + r.maxAgeDays + " d"
					+ (r.enabled ? "" : " (off)")).reduce((a, b) -> a + ", " + b).orElse("no rules") + (next.daily ? ", daily" : ", manual only"), clientIp(ctx));
			json(ctx, cleanup.view());
		}));
		// ── Server → Clean up: leftovers of removed mods, turned-off files, old update files, .bak copies ──
		routes.get("/api/cleanup/scan", guard(Permissions.FILES_READ, (ctx, me) -> json(ctx, Map.of("items", leftovers.scan(), "trash", files.trashSize(), "dimensionsListed", leftovers.dimensionsListed()))));
		routes.post("/api/cleanup/trash", guard(Permissions.FILES_WRITE, (ctx, me) -> {
			List<String> paths = strings(body(ctx), "paths");
			if (paths == null || paths.isEmpty()) {
				error(ctx, HttpStatus.BAD_REQUEST, "Nothing chosen.");
				return;
			}
			List<String> trashed = new ArrayList<>();
			List<String> gone = new ArrayList<>();
			List<String> failed = new ArrayList<>();
			// Entries inside files (scoreboard objectives, storage ids, level.dat's pack list): taken out, not trashed.
			List<String> edits = paths.stream().filter(leftovers::isEdit).toList();
			List<String> edited = new ArrayList<>();
			if (!edits.isEmpty()) {
				try {
					edited.addAll(leftovers.applyEdits(edits));
					audit.log(me.name(), "files.cleanup", "Took out " + String.join(", ", edited) + " (copies of the files as they were in .panel-trash)", clientIp(ctx));
				} catch (IOException | RuntimeException e) {
					for (String rel : edits) failed.add(rel + " (" + (e.getMessage() == null ? e.toString() : e.getMessage()) + ")");
				}
			}
			for (String rel : paths) {
				if (edits.contains(rel)) continue;
				// Only what the scan listed: this page can't be used to delete anything else.
				if (!leftovers.listed(rel)) {
					failed.add(rel + " (scan again)");
					continue;
				}
				try {
					Path p = files.resolve(rel);
					files.checkWritable(p);
					// A dimension the world settings keep: out of world_gen_settings.dat first, or it comes back.
					List<String> forget = leftovers.forgets(rel);
					if (!forget.isEmpty()) {
						leftovers.forget(forget);
						audit.log(me.name(), "files.cleanup", "Took " + String.join(", ", forget) + " out of world_gen_settings.dat", clientIp(ctx));
						if (!Files.exists(p)) {
							trashed.add(rel);
							continue;
						}
					}
					if (!Files.exists(p)) continue;
					(files.trash(p) ? trashed : gone).add(rel);
				} catch (IOException | RuntimeException e) {
					failed.add(rel + " (" + (e.getMessage() == null ? e.toString() : e.getMessage()) + ")");
				}
			}
			if (!trashed.isEmpty()) audit.log(me.name(), "files.cleanup", String.join(", ", trashed) + " (to .panel-trash, kept 7 days)", clientIp(ctx));
			if (!gone.isEmpty()) audit.log(me.name(), "files.cleanup", String.join(", ", gone) + " (deleted for good)", clientIp(ctx));
			json(ctx, Map.of("ok", true, "trashed", trashed, "edited", edited, "deletedForGood", gone, "failed", failed, "trash", files.trashSize()));
		}));
		routes.post("/api/cleanup/run", guard(Permissions.FILES_WRITE, (ctx, me) -> {
			List<LogCleanup.Candidate> deleted = cleanup.run();
			audit.log(me.name(), "files.cleanup", cleanup.lastResult(), clientIp(ctx));
			json(ctx, Map.of("ok", true, "deleted", deleted.size(), "result", cleanup.lastResult()));
		}));
	}

	/** Streams a zip without a temporary file. */
	private InputStream zipStream(List<Path> paths, Path base) throws IOException {
		PipedInputStream in = new PipedInputStream(1 << 16);
		PipedOutputStream out = new PipedOutputStream(in);
		Thread writer = new Thread(() -> {
			try (out) {
				files.zip(paths, base, out);
			} catch (IOException e) {
				// The download was cancelled.
			}
		}, "zip-download");
		writer.setDaemon(true);
		writer.start();
		return in;
	}

	/** "+3 −1 lines" without a full diff: lines only in the new or only in the old version. */
	static String changeSummary(String before, String after) {
		Map<String, Integer> counts = new HashMap<>();
		for (String l : (before == null ? "" : before).split("\n", -1)) counts.merge(l, 1, Integer::sum);
		int added = 0;
		for (String l : after.split("\n", -1)) {
			Integer c = counts.get(l);
			if (c == null || c == 0) added++;
			else counts.put(l, c - 1);
		}
		int removed = counts.values().stream().mapToInt(Integer::intValue).sum();
		return "+" + added + " −" + removed + " lines";
	}
}
