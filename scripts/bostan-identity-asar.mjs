import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

const MAX_HEADER_BYTES = 1024 * 1024;
const MAX_ENTRIES = 4096;
const MAX_MEMBER_BYTES = 8 * 1024 * 1024;
const MAX_COPY_BYTES = 32 * 1024 * 1024;
const utf8 = new TextDecoder("utf-8", { fatal: true });

function readAt(fd, size, position) {
  const bytes = Buffer.alloc(size);
  let count = 0;
  while (count < bytes.length) {
    const read = readSync(fd, bytes, count, bytes.length - count, position + count);
    if (read === 0) return null;
    count += read;
  }
  return bytes;
}

function isObject(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isSafeName(name) {
  // Report names verbatim, so exclude separators and characters that can alter
  // how a path is displayed. Never resolve a member as an operating system path.
  return name.length > 0 && name.length <= 255 && name !== "." && name !== ".." &&
    !/[\\/:!<>"|?*\p{Cc}\p{Cf}\p{Cs}\u2028\u2029]/u.test(name) && !/[. ]$/.test(name);
}

function readFileTree(fd, size) {
  // ASAR begins with a Pickle containing the byte length of a second Pickle.
  // That second Pickle contains exactly one UTF-8 JSON string padded to 4 bytes.
  const prefix = readAt(fd, 16, 0);
  if (!prefix || prefix.readUInt32LE(0) !== 4) return null;
  const pickleBytes = prefix.readUInt32LE(4);
  const jsonBytes = prefix.readUInt32LE(12);
  const padding = (4 - jsonBytes % 4) % 4;
  if (jsonBytes === 0 || pickleBytes > MAX_HEADER_BYTES || pickleBytes !== 8 + jsonBytes + padding ||
      prefix.readUInt32LE(8) !== pickleBytes - 4 || 8 + pickleBytes > size) return null;
  const json = readAt(fd, jsonBytes + padding, 16);
  if (!json || json.subarray(jsonBytes).some((byte) => byte !== 0)) return null;
  try {
    const header = JSON.parse(utf8.decode(json.subarray(0, jsonBytes)));
    return isObject(header?.files) ? { files: header.files, payloadOffset: 8 + pickleBytes } : null;
  } catch {
    return null;
  }
}

export function scanBostanIdentityAsar(filename, expectedStat, { onPath, onContent, onGap }) {
  const fd = openSync(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  try {
    const initial = fstatSync(fd);
    if (!initial.isFile() || !Number.isSafeInteger(initial.size) ||
        initial.dev !== expectedStat.dev || initial.ino !== expectedStat.ino ||
        initial.size !== expectedStat.size || initial.mtimeMs !== expectedStat.mtimeMs) {
      onGap("", "ASAR_FILE_CHANGED");
      return;
    }
    const tree = readFileTree(fd, initial.size);
    if (!tree) {
      onGap("", "ASAR_INVALID_HEADER");
      return;
    }
    const payloadBytes = initial.size - tree.payloadOffset;
    const members = [];
    let visited = 0;
    const walk = (files, parent, depth, unpacked) => {
      for (const [name, entry] of Object.entries(files)) {
        if (++visited > MAX_ENTRIES) return false;
        if (!isSafeName(name)) {
          onGap(parent, "ASAR_UNSAFE_MEMBER_NAME");
          continue;
        }
        const member = parent ? `${parent}/${name}` : name;
        onPath(member);
        if (!isObject(entry) || (Object.hasOwn(entry, "unpacked") && typeof entry.unpacked !== "boolean")) {
          onGap(member, "ASAR_INVALID_MEMBER");
        } else if (Object.hasOwn(entry, "link")) {
          onGap(member, "ASAR_LINK_NOT_FOLLOWED");
        } else if (Object.hasOwn(entry, "files")) {
          if (!isObject(entry.files) || Object.hasOwn(entry, "offset") || Object.hasOwn(entry, "size")) {
            onGap(member, "ASAR_INVALID_MEMBER");
          } else if (depth >= 32 || member.length > 1024) {
            onGap(member, "ASAR_PATH_LIMIT");
          } else if (!walk(entry.files, member, depth + 1, unpacked || entry.unpacked === true)) {
            return false;
          }
        } else if (unpacked || entry.unpacked === true) {
          onGap(member, "ASAR_UNPACKED_NOT_SCANNED");
        } else {
          const rawOffset = entry.offset;
          const offset = typeof rawOffset === "string" &&
            rawOffset.length > 0 && rawOffset.length <= 16 && !/[^0-9]/.test(rawOffset)
            ? Number(rawOffset) : NaN;
          const size = entry.size;
          if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) || size < 0 ||
              offset > payloadBytes || size > payloadBytes - offset) {
            onGap(member, "ASAR_INVALID_RANGE");
          } else {
            members.push({ member, offset, size });
          }
        }
      }
      return true;
    };
    if (!walk(tree.files, "", 1, false)) {
      onGap("", "ASAR_ENTRY_LIMIT");
      return;
    }

    let indexedThrough = 0;
    let copied = 0;
    let unindexedBytes = false;
    for (const { member, offset, size } of members.sort((left, right) => left.offset - right.offset)) {
      if (size !== 0) {
        if (offset < indexedThrough) {
          onGap(member, "ASAR_OVERLAPPING_RANGE");
          continue;
        }
        if (offset > indexedThrough) unindexedBytes = true;
        indexedThrough = offset + size;
      }
      if (size > MAX_MEMBER_BYTES) {
        onGap(member, "ASAR_MEMBER_SIZE_LIMIT");
        continue;
      }
      if (size > MAX_COPY_BYTES - copied) {
        onGap(member, "ASAR_COPY_BUDGET");
        continue;
      }
      const bytes = readAt(fd, size, tree.payloadOffset + offset);
      if (!bytes) {
        onGap(member, "ASAR_TRUNCATED_MEMBER");
        break;
      }
      copied += size;
      onContent(member, bytes);
    }
    if (unindexedBytes || indexedThrough !== payloadBytes) onGap("", "ASAR_UNINDEXED_BYTES");
    const final = fstatSync(fd);
    if (final.size !== initial.size || final.mtimeMs !== initial.mtimeMs || final.ctimeMs !== initial.ctimeMs) {
      onGap("", "ASAR_FILE_CHANGED");
    }
  } finally {
    closeSync(fd);
  }
}
