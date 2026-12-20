package eu.explorerseden.nicecontrolcenter.panel;

import java.util.ArrayList;
import java.util.List;

/**
 * Whether a Minecraft version fits a mod's "depends": {"minecraft": …} in fabric.mod.json, the way Fabric
 * Loader reads it: one string or a list of them (any may fit); within a string, space-separated parts that
 * must all fit. A part is "*", a version (exact; "26.4.x" or "26.4.*" for any 26.4.x), or a version after
 * =, >, >=, <, <=, ~ (same minor: ~26.4 is 26.4 up to 26.5) or ^ (same major). Pre-releases ("26.4-rc.1")
 * count as lower than their release. Anything it can't read counts as fitting: the server start decides.
 */
final class McRange {

	private McRange() {
	}

	/** True when any of the predicates fits mc, or when there are none. */
	static boolean allows(List<String> predicates, String mc) {
		if (predicates == null || predicates.isEmpty()) return true;
		for (String p : predicates) if (fits(p, mc)) return true;
		return false;
	}

	static boolean fits(String predicate, String mc) {
		String p = predicate.trim();
		if (p.isEmpty() || p.equals("*")) return true;
		for (String part : p.split("\\s+")) {
			Boolean ok = part(part, mc);
			if (ok != null && !ok) return false;
		}
		return true;
	}

	/** Null when the part can't be read. */
	private static Boolean part(String part, String mc) {
		String op = "=";
		for (String o : List.of(">=", "<=", ">", "<", "=", "~", "^")) {
			if (part.startsWith(o)) {
				op = o;
				part = part.substring(o.length());
				break;
			}
		}
		if (part.equals("*")) return true;
		Version v = Version.parse(mc);
		if (v == null) return null;
		// "26.4.x": treated as ~ of the part before the wildcard.
		String wild = part.replace('*', 'x').replace('X', 'x');
		if (wild.contains("x")) {
			int i = wild.indexOf(".x");
			if (i < 0 || !op.equals("=")) return null;
			Version base = Version.parse(wild.substring(0, i));
			if (base == null) return null;
			return v.compareTo(base) >= 0 && v.compareTo(base.bump(base.parts.size() - 1)) < 0;
		}
		Version r = Version.parse(part);
		if (r == null) return null;
		int c = v.compareTo(r);
		return switch (op) {
			case ">=" -> c >= 0;
			case "<=" -> c <= 0;
			case ">" -> c > 0;
			case "<" -> c < 0;
			case "~" -> c >= 0 && v.compareTo(r.bump(Math.min(1, r.parts.size() - 1))) < 0;
			case "^" -> c >= 0 && v.compareTo(r.bump(0)) < 0;
			default -> c == 0;
		};
	}

	/** Numbers, then an optional pre-release label; "26.4" equals "26.4.0". */
	private record Version(List<Integer> parts, String pre) implements Comparable<Version> {

		static Version parse(String s) {
			int plus = s.indexOf('+');
			if (plus >= 0) s = s.substring(0, plus);
			String pre = null;
			int dash = s.indexOf('-');
			if (dash >= 0) {
				pre = s.substring(dash + 1);
				s = s.substring(0, dash);
			}
			List<Integer> parts = new ArrayList<>();
			for (String n : s.split("\\.")) {
				try {
					parts.add(Integer.parseInt(n));
				} catch (NumberFormatException e) {
					return null;
				}
			}
			return parts.isEmpty() ? null : new Version(parts, pre);
		}

		/** The lowest version above everything that starts with parts[0..index]: 26.4 bumped at 1 is 26.5-. */
		Version bump(int index) {
			List<Integer> p = new ArrayList<>(parts.subList(0, index + 1));
			p.set(index, p.get(index) + 1);
			// "-" sorts below every release and pre-release of that version.
			return new Version(p, "");
		}

		@Override
		public int compareTo(Version o) {
			for (int i = 0; i < Math.max(parts.size(), o.parts.size()); i++) {
				int a = i < parts.size() ? parts.get(i) : 0;
				int b = i < o.parts.size() ? o.parts.get(i) : 0;
				if (a != b) return Integer.compare(a, b);
			}
			if (pre == null || o.pre == null) return pre == null ? (o.pre == null ? 0 : 1) : -1;
			return pre.compareTo(o.pre);
		}
	}
}
