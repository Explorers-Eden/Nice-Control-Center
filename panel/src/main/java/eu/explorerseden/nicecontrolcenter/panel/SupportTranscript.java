package eu.explorerseden.nicecontrolcenter.panel;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonObject;
import java.time.Instant;
import java.time.ZoneOffset;
import java.time.format.DateTimeFormatter;
import java.util.List;
import java.util.Map;

/** A ticket's conversation as one self-contained HTML page (panel download, DM to the opener). */
final class SupportTranscript {
	private static final DateTimeFormatter TIME = DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm 'UTC'").withZone(ZoneOffset.UTC);

	private SupportTranscript() {
	}

	@SuppressWarnings("unchecked")
	static String html(Map<String, Object> t, String server) {
		Support.TicketRow row = (Support.TicketRow) t.get("ticket");
		StringBuilder b = new StringBuilder(8192);
		b.append("<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\">");
		b.append("<title>Ticket #").append(row.number()).append(" · ").append(esc(server)).append("</title><style>")
				.append("body{font:15px/1.5 system-ui,sans-serif;background:#1e1f22;color:#dbdee1;margin:0;padding:24px}")
				.append("main{max-width:860px;margin:auto}h1{font-size:20px;margin:0 0 4px}.meta{color:#949ba4;font-size:13px;margin-bottom:16px}")
				.append(".answers{background:#2b2d31;border-radius:8px;padding:12px 16px;margin-bottom:16px}.answers dt{font-weight:600;color:#f2f3f5}.answers dd{margin:0 0 8px}")
				.append(".msg{display:flex;gap:12px;padding:6px 0}.msg img.av{width:36px;height:36px;border-radius:50%;flex:none;background:#313338}")
				.append(".who{font-weight:600;color:#f2f3f5}.staff .who{color:#7983f5}.bot .who{color:#5865f2}.time{color:#949ba4;font-size:12px;margin-left:6px}")
				.append(".text{white-space:pre-wrap;word-wrap:break-word}.deleted .text{text-decoration:line-through;color:#949ba4}")
				.append(".embed{border-left:4px solid #7983f5;background:#2b2d31;border-radius:4px;padding:8px 12px;margin-top:4px}")
				.append(".att a{color:#00a8fc}.att img{max-width:360px;max-height:280px;display:block;margin-top:4px;border-radius:4px}")
				.append("</style></head><body><main>");
		b.append("<h1>").append(esc(row.categoryName())).append(" · Ticket #").append(row.number()).append("</h1><div class=\"meta\">")
				.append(esc(server)).append(" · opened by ").append(esc(row.openerName())).append(" on ").append(TIME.format(Instant.ofEpochMilli(row.openedAt())));
		if (row.closedAt() != null) {
			b.append(" · closed ").append(TIME.format(Instant.ofEpochMilli(row.closedAt())));
			if (row.closedBy() != null) b.append(" by ").append(esc(row.closedBy()));
			if (row.closeReason() != null) b.append(": ").append(esc(row.closeReason()));
		}
		if (row.topic() != null && !row.topic().isBlank()) b.append("<br>Topic: ").append(esc(row.topic()));
		b.append("</div>");
		Object answers = t.get("answers");
		if (answers instanceof JsonArray arr && !arr.isEmpty()) {
			b.append("<dl class=\"answers\">");
			for (JsonElement e : arr) {
				if (!e.isJsonObject()) continue;
				JsonObject o = e.getAsJsonObject();
				b.append("<dt>").append(esc(str(o, "question"))).append("</dt><dd>").append(esc(str(o, "answer"))).append("</dd>");
			}
			b.append("</dl>");
		}
		for (Map<String, Object> m : (List<Map<String, Object>>) t.get("messages")) {
			String cls = "msg" + (Boolean.TRUE.equals(m.get("staff")) ? " staff" : "") + (Boolean.TRUE.equals(m.get("bot")) ? " bot" : "")
					+ (Boolean.TRUE.equals(m.get("deleted")) ? " deleted" : "");
			b.append("<div class=\"").append(cls).append("\">");
			Object av = m.get("avatar");
			if (av instanceof String s && s.startsWith("https://")) b.append("<img class=\"av\" alt=\"\" src=\"").append(esc(s)).append("\">");
			else b.append("<img class=\"av\" alt=\"\">");
			b.append("<div><span class=\"who\">").append(esc((String) m.get("author"))).append("</span>");
			if (m.get("panelUser") != null) b.append(" <span class=\"time\">via panel</span>");
			b.append("<span class=\"time\">").append(TIME.format(Instant.ofEpochMilli((Long) m.get("at"))));
			if (m.get("edited") != null) b.append(" · edited");
			if (Boolean.TRUE.equals(m.get("deleted"))) b.append(" · deleted");
			b.append("</span>");
			String content = (String) m.get("content");
			if (content != null && !content.isEmpty()) b.append("<div class=\"text\">").append(esc(content)).append("</div>");
			if (m.get("embeds") instanceof JsonArray embeds) for (JsonElement e : embeds) {
				if (!e.isJsonObject()) continue;
				JsonObject o = e.getAsJsonObject();
				b.append("<div class=\"embed\">");
				if (o.has("title")) b.append("<div class=\"who\">").append(esc(str(o, "title"))).append("</div>");
				if (o.has("description")) b.append("<div class=\"text\">").append(esc(str(o, "description"))).append("</div>");
				if (o.get("fields") instanceof JsonArray fields) for (JsonElement f : fields) {
					if (!f.isJsonObject()) continue;
					b.append("<div><b>").append(esc(str(f.getAsJsonObject(), "name"))).append("</b><div class=\"text\">")
							.append(esc(str(f.getAsJsonObject(), "value"))).append("</div></div>");
				}
				b.append("</div>");
			}
			if (m.get("attachments") instanceof JsonArray atts) for (JsonElement e : atts) {
				if (!e.isJsonObject()) continue;
				JsonObject o = e.getAsJsonObject();
				String url = str(o, "url");
				String name = str(o, "name");
				b.append("<div class=\"att\">📎 ");
				if (url.startsWith("https://")) b.append("<a href=\"").append(esc(url)).append("\">").append(esc(name)).append("</a>");
				else b.append(esc(name));
				String type = str(o, "contentType");
				if (type.startsWith("image/") && url.startsWith("https://")) b.append("<img alt=\"\" src=\"").append(esc(url)).append("\">");
				b.append("</div>");
			}
			b.append("</div></div>");
		}
		b.append("</main></body></html>");
		return b.toString();
	}

	private static String str(JsonObject o, String key) {
		JsonElement e = o.get(key);
		return e == null || e.isJsonNull() ? "" : e.getAsString();
	}

	static String esc(String s) {
		if (s == null) return "";
		StringBuilder b = new StringBuilder(s.length() + 16);
		for (int i = 0; i < s.length(); i++) {
			char c = s.charAt(i);
			switch (c) {
				case '<' -> b.append("&lt;");
				case '>' -> b.append("&gt;");
				case '&' -> b.append("&amp;");
				case '"' -> b.append("&quot;");
				case '\'' -> b.append("&#39;");
				default -> b.append(c);
			}
		}
		return b.toString();
	}
}
