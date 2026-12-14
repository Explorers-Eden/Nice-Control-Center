package eu.explorerseden.nicecontrolcenter.panel;

import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.DataInputStream;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.StandardCopyOption;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.zip.GZIPInputStream;
import java.util.zip.GZIPOutputStream;

/**
 * Just enough NBT to read and rewrite a gzipped .dat file (world_gen_settings.dat) without losing anything:
 * every tag keeps its type. Compounds are LinkedHashMaps of name → Tag, lists are ListTags.
 */
final class Nbt {
	private Nbt() {
	}

	record Tag(int type, Object value) {
		@SuppressWarnings("unchecked")
		Map<String, Tag> compound() {
			return type == 10 ? (Map<String, Tag>) value : null;
		}
	}

	record ListTag(int elementType, List<Object> items) {
	}

	record Root(String name, Tag tag) {
	}

	static Root read(Path file) throws IOException {
		try (InputStream raw = new BufferedInputStream(Files.newInputStream(file));
				DataInputStream in = new DataInputStream(new BufferedInputStream(new GZIPInputStream(raw)))) {
			int type = in.readUnsignedByte();
			if (type != 10) throw new IOException("Not an NBT compound: " + file.getFileName());
			String name = in.readUTF();
			return new Root(name, new Tag(10, payload(in, 10, 0)));
		}
	}

	/** Writes next to the file first, then swaps it in. */
	static void write(Path file, Root root) throws IOException {
		Path tmp = file.resolveSibling(file.getFileName() + ".panel-tmp");
		try (OutputStream raw = Files.newOutputStream(tmp);
				DataOutputStream out = new DataOutputStream(new BufferedOutputStream(new GZIPOutputStream(raw)))) {
			out.writeByte(10);
			out.writeUTF(root.name());
			payload(out, 10, root.tag().value());
		}
		Files.move(tmp, file, StandardCopyOption.REPLACE_EXISTING, StandardCopyOption.ATOMIC_MOVE);
	}

	private static Object payload(DataInputStream in, int type, int depth) throws IOException {
		if (depth > 512) throw new IOException("NBT nested too deep");
		switch (type) {
			case 1: return in.readByte();
			case 2: return in.readShort();
			case 3: return in.readInt();
			case 4: return in.readLong();
			case 5: return in.readFloat();
			case 6: return in.readDouble();
			case 7: {
				byte[] b = new byte[in.readInt()];
				in.readFully(b);
				return b;
			}
			case 8: return in.readUTF();
			case 9: {
				int et = in.readUnsignedByte();
				int n = in.readInt();
				List<Object> items = new ArrayList<>(Math.max(0, n));
				for (int i = 0; i < n; i++) items.add(payload(in, et, depth + 1));
				return new ListTag(et, items);
			}
			case 10: {
				Map<String, Tag> map = new LinkedHashMap<>();
				while (true) {
					int t = in.readUnsignedByte();
					if (t == 0) return map;
					String name = in.readUTF();
					map.put(name, new Tag(t, payload(in, t, depth + 1)));
				}
			}
			case 11: {
				int[] a = new int[in.readInt()];
				for (int i = 0; i < a.length; i++) a[i] = in.readInt();
				return a;
			}
			case 12: {
				long[] a = new long[in.readInt()];
				for (int i = 0; i < a.length; i++) a[i] = in.readLong();
				return a;
			}
			default: throw new IOException("Unknown NBT tag type " + type);
		}
	}

	@SuppressWarnings("unchecked")
	private static void payload(DataOutputStream out, int type, Object v) throws IOException {
		switch (type) {
			case 1 -> out.writeByte((Byte) v);
			case 2 -> out.writeShort((Short) v);
			case 3 -> out.writeInt((Integer) v);
			case 4 -> out.writeLong((Long) v);
			case 5 -> out.writeFloat((Float) v);
			case 6 -> out.writeDouble((Double) v);
			case 7 -> {
				byte[] b = (byte[]) v;
				out.writeInt(b.length);
				out.write(b);
			}
			case 8 -> out.writeUTF((String) v);
			case 9 -> {
				ListTag l = (ListTag) v;
				out.writeByte(l.elementType());
				out.writeInt(l.items().size());
				for (Object o : l.items()) payload(out, l.elementType(), o);
			}
			case 10 -> {
				for (Map.Entry<String, Tag> e : ((Map<String, Tag>) v).entrySet()) {
					out.writeByte(e.getValue().type());
					out.writeUTF(e.getKey());
					payload(out, e.getValue().type(), e.getValue().value());
				}
				out.writeByte(0);
			}
			case 11 -> {
				int[] a = (int[]) v;
				out.writeInt(a.length);
				for (int i : a) out.writeInt(i);
			}
			case 12 -> {
				long[] a = (long[]) v;
				out.writeInt(a.length);
				for (long l : a) out.writeLong(l);
			}
			default -> throw new IOException("Unknown NBT tag type " + type);
		}
	}
}
