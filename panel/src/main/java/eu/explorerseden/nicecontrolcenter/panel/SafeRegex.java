package eu.explorerseden.nicecontrolcenter.panel;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;
import java.util.regex.Pattern;
import java.util.regex.PatternSyntaxException;

/**
 * Regular expressions typed in the panel (auto tags, blocked words) run against every Discord message, so
 * a careless one ("(a+)+$") must not hang the bot: the text is capped and matching gives up after a few
 * milliseconds. Patterns are case-insensitive and cached.
 */
final class SafeRegex {
	static final int MAX_INPUT = 2000;
	private static final long LIMIT_NANOS = 20_000_000L;
	private static final Map<String, Pattern> CACHE = new ConcurrentHashMap<>();

	private SafeRegex() {
	}

	/** Null when the pattern is fine, else what's wrong with it (for the panel). */
	static String problem(String regex) {
		if (regex == null || regex.isBlank()) return null;
		try {
			Pattern.compile(regex, Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE);
			return null;
		} catch (PatternSyntaxException e) {
			return e.getDescription() + (e.getIndex() >= 0 ? " (at character " + (e.getIndex() + 1) + ")" : "");
		}
	}

	/** Whether the pattern occurs in the text; false for an empty or broken pattern and when matching takes too long. */
	static boolean find(String regex, String text) {
		if (regex == null || regex.isBlank() || text == null) return false;
		Pattern p;
		try {
			p = CACHE.computeIfAbsent(regex, r -> Pattern.compile(r, Pattern.CASE_INSENSITIVE | Pattern.UNICODE_CASE));
		} catch (PatternSyntaxException e) {
			return false;
		}
		String input = text.length() > MAX_INPUT ? text.substring(0, MAX_INPUT) : text;
		try {
			return p.matcher(new Deadline(input, System.nanoTime() + LIMIT_NANOS)).find();
		} catch (TooSlow e) {
			return false;
		}
	}

	private static final class TooSlow extends RuntimeException {
		TooSlow() {
			super(null, null, false, false);
		}
	}

	/** Text that throws once the time is up; the regex engine reads it character by character. */
	private record Deadline(CharSequence text, long until) implements CharSequence {
		@Override
		public char charAt(int index) {
			if (System.nanoTime() > until) throw new TooSlow();
			return text.charAt(index);
		}

		@Override
		public int length() {
			return text.length();
		}

		@Override
		public CharSequence subSequence(int start, int end) {
			return new Deadline(text.subSequence(start, end), until);
		}

		@Override
		public String toString() {
			return text.toString();
		}
	}
}
