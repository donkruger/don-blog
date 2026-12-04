import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import matter from "gray-matter";
import { KokoroTTS, TextSplitterStream } from "kokoro-js";

const toolDir = dirname(fileURLToPath(import.meta.url));
const root = resolve(toolDir, "../..");
const contentDir = join(root, "content/posts");
const transcriptDir = join(root, "content/audio");
const audioDir = join(root, "public/audio");

const args = process.argv.slice(2);
const slug = args.find((arg) => !arg.startsWith("--"));
const prepareOnly = args.includes("--prepare-only");
const fromTranscript = args.includes("--from-transcript");
const voiceArg = args.find((arg) => arg.startsWith("--voice="));
const versionArg = args.find((arg) => arg.startsWith("--version="));
const voice = voiceArg?.split("=")[1] ?? "bm_george";
const version = versionArg?.split("=")[1] ?? "v1";

if (!slug) {
  console.error(
    "Usage: npm run audio -- <post-slug> [--prepare-only|--from-transcript] [--voice=bm_fable]",
  );
  process.exit(1);
}

const post = findPost(slug);
const transcriptPath = join(transcriptDir, `${slug}.txt`);
if (!/^[a-z0-9-]+$/i.test(version)) {
  throw new Error(`Invalid audio version "${version}".`);
}

const outputPath = join(audioDir, `${slug}-${version}.mp3`);

if (!fromTranscript) {
  mkdirSync(transcriptDir, { recursive: true });
  writeFileSync(transcriptPath, createTranscript(post), "utf8");
  console.log(`Prepared narration transcript: ${relativeToRoot(transcriptPath)}`);
}

if (prepareOnly) {
  process.exit(0);
}

if (!existsSync(transcriptPath)) {
  throw new Error(
    `Missing ${relativeToRoot(transcriptPath)}. Run with --prepare-only first.`,
  );
}

assertCommand("ffmpeg");
assertCommand("ffprobe");
mkdirSync(audioDir, { recursive: true });

const narration = readFileSync(transcriptPath, "utf8").trim();
if (!narration) {
  throw new Error(`Narration transcript is empty: ${relativeToRoot(transcriptPath)}`);
}

const workDir = mkdtempSync(join(tmpdir(), `don-blog-${slug}-`));

try {
  console.log(`Loading Kokoro-82M (fp32, CPU) with voice ${voice}…`);
  const tts = await KokoroTTS.from_pretrained(
    "onnx-community/Kokoro-82M-v1.0-ONNX",
    {
      dtype: "fp32",
      device: "cpu",
    },
  );

  const files = [];
  let index = 0;

  const splitter = new TextSplitterStream();
  splitter.push(narration);
  splitter.close();

  for await (const { text, audio } of tts.stream(splitter, {
    voice,
    speed: 1.03,
  })) {
    const path = join(workDir, `${String(index).padStart(4, "0")}.wav`);
    await audio.save(path);
    validateWav(path, text);
    files.push(path);
    index += 1;
    console.log(`[${index}] ${text}`);
  }

  if (!files.length) {
    throw new Error("Kokoro did not generate any audio chunks.");
  }

  const concatPath = join(workDir, "chunks.txt");
  writeFileSync(
    concatPath,
    files.map((path) => `file '${path.replaceAll("'", "'\\''")}'`).join("\n"),
    "utf8",
  );

  execFileSync(
    "ffmpeg",
    [
      "-y",
      "-hide_banner",
      "-loglevel",
      "warning",
      "-f",
      "concat",
      "-safe",
      "0",
      "-i",
      concatPath,
      "-af",
      "alimiter=limit=0.9:attack=5:release=50:level=false",
      "-vn",
      "-ac",
      "1",
      "-ar",
      "24000",
      "-codec:a",
      "libmp3lame",
      "-b:a",
      "64k",
      "-metadata",
      `title=${post.data.title}`,
      "-metadata",
      "artist=Don Kruger",
      outputPath,
    ],
    { stdio: "inherit" },
  );

  const duration = Number(
    execFileSync(
      "ffprobe",
      [
        "-v",
        "error",
        "-show_entries",
        "format=duration",
        "-of",
        "default=noprint_wrappers=1:nokey=1",
        outputPath,
      ],
      { encoding: "utf8" },
    ).trim(),
  );

  console.log(
    `Generated ${relativeToRoot(outputPath)} (${formatDuration(duration)}, ${files.length} chunks).`,
  );
} finally {
  rmSync(workDir, { recursive: true, force: true });
}

function findPost(targetSlug) {
  for (const file of readdirSync(contentDir)) {
    if (!file.endsWith(".md")) continue;
    const path = join(contentDir, file);
    const parsed = matter(readFileSync(path, "utf8"));
    const parsedSlug = String(parsed.data.slug ?? file.replace(/\.md$/, ""));
    if (parsedSlug === targetSlug) {
      return { ...parsed, path };
    }
  }

  throw new Error(`No post found with slug "${targetSlug}".`);
}

function createTranscript(post) {
  let text = post.content;

  text = text
    .replace(/<figure\b[\s\S]*?<\/figure>/gi, "\n")
    .replace(/<p\b[^>]*class=["'][^"']*post-read-time[^"']*["'][^>]*>[\s\S]*?<\/p>/gi, "\n")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\((?:[^()]|\([^)]*\))*\)/g, "$1")
    .replace(/^#{1,6}\s+(.+)$/gm, "$1.")
    .replace(/<[^>]+>/g, " ")
    .replace(/^\s*[-*+]\s+/gm, "")
    .replace(/^\s*\d+\.\s+/gm, "")
    .replace(/[*_~`]/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/sh!t/gi, "shit")
    .replace(/[ \t]+/g, " ")
    .replace(/\n\s*\n\s*\n+/g, "\n\n")
    .trim();

  return `${applyPronunciations(text)}\n`;
}

function applyPronunciations(text) {
  return text
    .replace(/\bjou lekker ding\b/gi, "yo lekka ding")
    .replace(/\bEasyEquities\b/g, "Easy Equities")
    .replace(/\bEasyCrypto\b/g, "Easy Crypto")
    .replace(/\bEasyProperties\b/g, "Easy Properties")
    .replace(/\bEasyCredit\b/g, "Easy Credit")
    .replace(/\bEasyProtect\b/g, "Easy Protect")
    .replace(/\bEasyMortgages\b/g, "Easy Mortgages")
    .replace(/\bUI\/UX\b/g, "U I and U X")
    .replace(/\bUI\b/g, "U I")
    .replace(/\bUX\b/g, "U X")
    .replace(/\bCSDP\b/g, "C S D P")
    .replace(/\bFWT\b/g, "F W T")
    .replace(/\bETFs?\b/g, (value) => (value === "ETF" ? "E T F" : "E T Fs"))
    .replace(/\bSENS\b/g, "sens")
    .replace(/\bKZN\b/g, "K Z N")
    .replace(/\bAI\b/g, "A I")
    .replace(/\bFY(\d{4})\b/g, "financial year $1")
    .replace(/\bR(?=\d)/g, "rand ")
    .replace(/\bStrate\b/g, "Straight")
    .replace(/\bCarel\b/g, "Kah-rel")
    .replace(/\bAlthea\b/g, "Al-thee-uh")
    .replace(/\bFylom\b/g, "Fye-lom");
}

function assertCommand(command) {
  try {
    execFileSync(command, ["-version"], { stdio: "ignore" });
  } catch {
    throw new Error(`${command} is required to generate post audio.`);
  }
}

function validateWav(path, text) {
  const wav = readFileSync(path);
  let offset = 12;

  while (offset + 8 <= wav.length) {
    const chunkId = wav.toString("ascii", offset, offset + 4);
    const chunkSize = wav.readUInt32LE(offset + 4);
    const dataStart = offset + 8;

    if (chunkId === "data") {
      let peak = 0;
      for (
        let cursor = dataStart;
        cursor + 4 <= dataStart + chunkSize;
        cursor += 4
      ) {
        const sample = wav.readFloatLE(cursor);
        if (!Number.isFinite(sample)) {
          throw new Error(`Invalid audio sample generated for: ${text}`);
        }
        peak = Math.max(peak, Math.abs(sample));
      }
      if (peak > 4) {
        throw new Error(
          `Out-of-range audio peak (${peak.toFixed(3)}) generated for: ${text}`,
        );
      }
      return;
    }

    offset = dataStart + chunkSize + (chunkSize % 2);
  }

  throw new Error(`Missing WAV data chunk for: ${text}`);
}

function formatDuration(seconds) {
  const rounded = Math.round(seconds);
  const minutes = Math.floor(rounded / 60);
  const remaining = String(rounded % 60).padStart(2, "0");
  return `${minutes}:${remaining}`;
}

function relativeToRoot(path) {
  return path.replace(`${root}/`, "");
}
