import express from "express";
import multer from "multer";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import sharp from "sharp";

const router = express.Router();
const run = promisify(execFile);

const MAX_FILE_SIZE_BYTES = 100 * 1024 * 1024;
const MAX_FILES = 10;
const EXEC_TIMEOUT_MS = 60_000;
const MAX_ARCHIVE_FILES = 100;
const MAX_ARCHIVE_UNCOMPRESSED_BYTES = 150 * 1024 * 1024;

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_FILE_SIZE_BYTES, files: MAX_FILES },
});

const officeFormats = new Set(["docx", "txt", "html", "xlsx", "csv", "tsv", "pptx"]);
const writerFormats = new Set(["docx", "txt", "html"]);
const imageFormats = new Set(["jpg", "jpeg", "png", "webp", "avif"]);
const audioFormats = new Set(["mp3", "wav", "flac", "aac", "m4a"]);
const videoFormats = new Set(["mp4", "mov", "mkv", "webm", "avi"]);

const conversionTargets = new Map([
  ["pdf", new Set(["docx", "txt", "html", "png", "jpg", "compress", "split", "merge"])],
  ["docx", new Set(["pdf", "txt", "html"])],
  ["txt", new Set(["pdf", "docx", "html"])],
  ["html", new Set(["pdf", "docx", "txt"])],
  ["pptx", new Set(["pdf"])],
  ["xlsx", new Set(["pdf", "csv", "tsv"])],
  ["csv", new Set(["pdf", "xlsx", "tsv"])],
  ["tsv", new Set(["pdf", "xlsx", "csv"])],
  ["jpg", new Set(["png", "webp", "avif"])],
  ["jpeg", new Set(["png", "webp", "avif"])],
  ["png", new Set(["jpg", "webp", "avif"])],
  ["webp", new Set(["jpg", "png", "avif"])],
  ["avif", new Set(["jpg", "png", "webp"])],
  ["mp3", new Set(["wav", "m4a", "flac", "aac"])],
  ["wav", new Set(["mp3", "m4a", "flac", "aac"])],
  ["m4a", new Set(["mp3", "wav", "flac", "aac"])],
  ["flac", new Set(["mp3", "wav", "m4a", "aac"])],
  ["aac", new Set(["mp3", "wav", "m4a", "flac"])],
  ["mp4", new Set(["mov", "mkv", "webm", "gif", "mp3", "wav", "m4a", "flac", "aac"])],
  ["mov", new Set(["mp4", "mkv", "webm", "gif", "mp3", "wav", "m4a", "flac", "aac"])],
  ["mkv", new Set(["mp4", "mov", "webm", "gif", "mp3", "wav", "m4a", "flac", "aac"])],
  ["webm", new Set(["mp4", "mov", "mkv", "gif", "mp3", "wav", "m4a", "flac", "aac"])],
  ["avi", new Set(["mp4", "mov", "mkv", "webm", "gif", "mp3", "wav"])],
  ["zip", new Set(["extract"])],
]);

const officeTargets = new Map([
  ["docx", "docx"],
  ["txt", "txt:Text"],
  ["html", "html:XHTML Writer File"],
  ["xlsx", "xlsx"],
  ["csv", "csv:Text - txt - csv (StarCalc)"],
  ["tsv", "csv:Text - txt - csv (StarCalc)"],
  ["pptx", "pptx"],
  ["pdf", "pdf:writer_pdf_Export"],
]);

function ext(name) {
  return path.extname(path.basename(name)).slice(1).toLowerCase();
}

function safeName(name, fallback = "file") {
  const base = path.basename(String(name || fallback)).replace(/[^\w.-]+/g, "_");
  const trimmed = base.replace(/^[.-]+/, "").slice(0, 120);
  return trimmed || fallback;
}

function mimeFor(format) {
  const map = {
    pdf: "application/pdf",
    txt: "text/plain; charset=utf-8",
    html: "text/html; charset=utf-8",
    csv: "text/csv; charset=utf-8",
    tsv: "text/tab-separated-values; charset=utf-8",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    jpg: "image/jpeg",
    jpeg: "image/jpeg",
    png: "image/png",
    webp: "image/webp",
    avif: "image/avif",
    gif: "image/gif",
    mp3: "audio/mpeg",
    wav: "audio/wav",
    flac: "audio/flac",
    aac: "audio/aac",
    m4a: "audio/mp4",
    mp4: "video/mp4",
    mov: "video/quicktime",
    mkv: "video/x-matroska",
    webm: "video/webm",
    avi: "video/x-msvideo",
    zip: "application/zip",
  };
  return map[format] || "application/octet-stream";
}

function supportedConversion(from, to) {
  return conversionTargets.get(from)?.has(to) || false;
}

async function hasBinary(bin) {
  try {
    await run("which", [bin], { timeout: 3000 });
    return true;
  } catch {
    return false;
  }
}

router.get("/capabilities", async (_req, res) => {
  const binaries = [
    "ffmpeg",
    "soffice",
    "pdftotext",
    "pdftoppm",
    "pdfseparate",
    "pdfunite",
    "gs",
    "zip",
    "unzip",
    "tesseract",
    "heif-convert",
  ];
  const results = await Promise.all(
    binaries.map(async (bin) => [bin, await hasBinary(bin)])
  );
  const tools = Object.fromEntries(results);

  return res.json({
    success: true,
    maxFileSizeBytes: MAX_FILE_SIZE_BYTES,
    maxFiles: MAX_FILES,
    tools,
    categories: {
      images: true, // sharp is bundled in Node
      office: Boolean(tools.soffice),
      pdfText: Boolean(tools.pdftotext),
      pdfImages: Boolean(tools.pdftoppm),
      pdfMergeSplit: Boolean(tools.pdfunite && tools.pdfseparate),
      pdfCompress: Boolean(tools.gs),
      audioVideo: Boolean(tools.ffmpeg),
      zipArchive: Boolean(tools.zip && tools.unzip),
      ocr: Boolean(tools.tesseract),
      heic: Boolean(tools["heif-convert"]),
    },
  });
});

async function convertWithSoffice(input, outDir, to, sourceFormat) {
  const target = officeTargets.get(to);
  if (!target) {
    throw new Error(`${sourceFormat.toUpperCase()} to ${to.toUpperCase()} is not supported.`);
  }
  const profileDir = await fs.mkdtemp(path.join(outDir, "lo-profile-"));
  const before = new Set(await fs.readdir(outDir));
  try {
    await run(
      "soffice",
      [
        `-env:UserInstallation=file://${profileDir}`,
        "--headless",
        "--convert-to",
        target,
        "--outdir",
        outDir,
        input,
      ],
      {
        maxBuffer: 16 * 1024 * 1024,
        timeout: EXEC_TIMEOUT_MS,
      }
    );
  } finally {
    await fs.rm(profileDir, { recursive: true, force: true }).catch(() => {});
  }
  const after = await fs.readdir(outDir);
  const created = after.filter(
    (name) =>
      !before.has(name) &&
      name !== path.basename(input) &&
      !name.startsWith("lo-profile-")
  );
  const exact = created.find((name) => path.extname(name).slice(1).toLowerCase() === to);
  const outputName = exact || created[0];
  if (!outputName) {
    throw new Error(`${sourceFormat.toUpperCase()} to ${to.toUpperCase()} produced no output.`);
  }
  return { path: path.join(outDir, outputName), name: safeName(outputName), format: to };
}

async function safeExtractZip(zipPath, extractDir) {
  const { stdout } = await run("unzip", ["-Z1", "--", zipPath], {
    maxBuffer: 4 * 1024 * 1024,
    timeout: 15_000,
  });
  const entries = stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  if (entries.length === 0) {
    throw new Error("Archive is empty.");
  }
  if (entries.length > MAX_ARCHIVE_FILES) {
    throw new Error(`Archive contains more than ${MAX_ARCHIVE_FILES} entries.`);
  }

  for (const entry of entries) {
    if (
      path.isAbsolute(entry) ||
      entry.includes("..") ||
      entry.includes("\\") ||
      entry.startsWith("~") ||
      entry.startsWith("-")
    ) {
      throw new Error("Archive rejected due to unsafe entry path.");
    }
  }

  await run("unzip", ["-q", "-o", "--", zipPath, "-d", extractDir], {
    maxBuffer: 8 * 1024 * 1024,
    timeout: EXEC_TIMEOUT_MS,
  });

  // Verify extracted files stay within extractDir and reject symlinks or zip bombs.
  const collected = [];
  let totalBytes = 0;

  async function walk(dir) {
    const dirents = await fs.readdir(dir, { withFileTypes: true });
    for (const dirent of dirents) {
      const fullPath = path.join(dir, dirent.name);
      const resolved = path.resolve(fullPath);
      if (!resolved.startsWith(path.resolve(extractDir) + path.sep)) {
        throw new Error("Archive extraction escaped target directory.");
      }
      if (dirent.isSymbolicLink()) {
        await fs.unlink(fullPath);
        continue;
      }
      if (dirent.isDirectory()) {
        await walk(fullPath);
      } else if (dirent.isFile()) {
        const stat = await fs.stat(fullPath);
        totalBytes += stat.size;
        if (totalBytes > MAX_ARCHIVE_UNCOMPRESSED_BYTES) {
          throw new Error("Archive exceeds safe uncompressed size limit.");
        }
        collected.push({ path: fullPath, name: safeName(path.relative(extractDir, fullPath)) });
      }
    }
  }

  await walk(extractDir);
  if (collected.length === 0) {
    throw new Error("No safe files found inside archive.");
  }
  return collected;
}

async function convertOne(file, index, from, to, workDir) {
  const cleanOriginal = safeName(file.originalname, `input-${index}.${from}`);
  const inputName = `${index}-${cleanOriginal}`;
  const input = path.join(workDir, inputName);
  await fs.writeFile(input, file.buffer);
  const base = safeName(path.basename(cleanOriginal, path.extname(cleanOriginal)), `output-${index}`);

  if (from === to) {
    throw new Error(`${from.toUpperCase()} to ${to.toUpperCase()} is not a conversion.`);
  }
  if (!supportedConversion(from, to)) {
    throw new Error(`${from.toUpperCase()} to ${to.toUpperCase()} is not supported.`);
  }

  if (imageFormats.has(from) && imageFormats.has(to)) {
    const output = path.join(workDir, `${index}-${base}.${to}`);
    let pipeline = sharp(input);
    if (to === "jpg" || to === "jpeg") pipeline = pipeline.jpeg({ quality: 92 });
    else if (to === "png") pipeline = pipeline.png();
    else if (to === "webp") pipeline = pipeline.webp({ quality: 92 });
    else if (to === "avif") pipeline = pipeline.avif({ quality: 85 });
    await pipeline.toFile(output);
    return { path: output, name: `${base}.${to}`, format: to };
  }

  if (from === "pdf" && to === "txt") {
    const output = path.join(workDir, `${index}-${base}.txt`);
    await run("pdftotext", ["-layout", input, output], { timeout: EXEC_TIMEOUT_MS });
    return { path: output, name: `${base}.txt`, format: "txt" };
  }

  if (from === "pdf" && (to === "png" || to === "jpg")) {
    const prefix = path.join(workDir, `${index}-${base}-page`);
    await run(
      "pdftoppm",
      [to === "jpg" ? "-jpeg" : "-png", "-r", "150", input, prefix],
      { timeout: EXEC_TIMEOUT_MS }
    );
    const files = (await fs.readdir(workDir))
      .filter((name) => name.startsWith(`${index}-${base}-page-`))
      .sort();
    if (files.length === 0) {
      throw new Error("PDF rendered no pages. The file may be encrypted or corrupted.");
    }
    if (files.length === 1) {
      return { path: path.join(workDir, files[0]), name: `${base}.${to}`, format: to };
    }
    return {
      paths: files.map((name) => path.join(workDir, name)),
      archive: true,
      name: `${base}-pages.zip`,
      format: "zip",
    };
  }

  if (from === "pdf" && to === "split") {
    const pattern = path.join(workDir, `${index}-${base}-p%d.pdf`);
    await run("pdfseparate", [input, pattern], { timeout: EXEC_TIMEOUT_MS });
    const files = (await fs.readdir(workDir))
      .filter((name) => name.startsWith(`${index}-${base}-p`) && name.endsWith(".pdf"))
      .sort();
    if (files.length === 0) {
      throw new Error("Could not split PDF pages.");
    }
    return {
      paths: files.map((name) => path.join(workDir, name)),
      archive: true,
      name: `${base}-split.zip`,
      format: "zip",
    };
  }

  if (from === "pdf" && to === "compress") {
    const output = path.join(workDir, `${index}-${base}-compressed.pdf`);
    await run(
      "gs",
      [
        "-sDEVICE=pdfwrite",
        "-dCompatibilityLevel=1.4",
        "-dPDFSETTINGS=/ebook",
        "-dNOPAUSE",
        "-dQUIET",
        "-dBATCH",
        `-sOutputFile=${output}`,
        input,
      ],
      { timeout: EXEC_TIMEOUT_MS }
    );
    return { path: output, name: `${base}-compressed.pdf`, format: "pdf" };
  }

  if (from === "pdf" && writerFormats.has(to)) {
    const txt = path.join(workDir, `${index}-${base}.txt`);
    await run("pdftotext", ["-layout", input, txt], { timeout: EXEC_TIMEOUT_MS });
    return convertWithSoffice(txt, workDir, to, from);
  }

  if (officeFormats.has(from) && (to === "pdf" || officeFormats.has(to))) {
    return convertWithSoffice(input, workDir, to, from);
  }

  if (videoFormats.has(from) && to === "gif") {
    const output = path.join(workDir, `${index}-${base}.gif`);
    await run(
      "ffmpeg",
      ["-y", "-t", "15", "-i", input, "-vf", "fps=10,scale=640:-1:flags=lanczos", output],
      { maxBuffer: 16 * 1024 * 1024, timeout: EXEC_TIMEOUT_MS }
    );
    return { path: output, name: `${base}.gif`, format: "gif" };
  }

  if (
    (videoFormats.has(from) && (videoFormats.has(to) || audioFormats.has(to))) ||
    (audioFormats.has(from) && audioFormats.has(to))
  ) {
    const output = path.join(workDir, `${index}-${base}.${to}`);
    await run("ffmpeg", ["-y", "-i", input, output], {
      maxBuffer: 16 * 1024 * 1024,
      timeout: EXEC_TIMEOUT_MS,
    });
    return { path: output, name: `${base}.${to}`, format: to };
  }

  if (from === "zip" && to === "extract") {
    const extractDir = path.join(workDir, `${index}-extracted`);
    await fs.mkdir(extractDir, { recursive: true });
    const extracted = await safeExtractZip(input, extractDir);
    if (extracted.length === 1) {
      const onlyExt = ext(extracted[0].name);
      return { path: extracted[0].path, name: extracted[0].name, format: onlyExt || "bin" };
    }
    return {
      paths: extracted.map((item) => item.path),
      archive: true,
      name: `${base}-extracted.zip`,
      format: "zip",
    };
  }

  throw new Error(`${from.toUpperCase()} to ${to.toUpperCase()} is not available.`);
}

async function zipFiles(files, target) {
  if (!files.length) throw new Error("No files available to archive.");
  const stageDir = await fs.mkdtemp(path.join(path.dirname(target), "zip-stage-"));
  try {
    const relativePaths = [];
    for (let i = 0; i < files.length; i += 1) {
      const targetName = `${i + 1}-${safeName(files[i].name, `file-${i + 1}`)}`;
      await fs.copyFile(files[i].path, path.join(stageDir, targetName));
      relativePaths.push(targetName);
    }
    await run("zip", ["-j", target, "--", ...relativePaths], {
      cwd: stageDir,
      maxBuffer: 16 * 1024 * 1024,
      timeout: EXEC_TIMEOUT_MS,
    });
    return target;
  } finally {
    await fs.rm(stageDir, { recursive: true, force: true }).catch(() => {});
  }
}

function handleUpload(req, res, next) {
  upload.array("files", MAX_FILES)(req, res, (err) => {
    if (!err) return next();
    if (err instanceof multer.MulterError) {
      if (err.code === "LIMIT_FILE_SIZE") {
        return res.status(413).json({
          error: `File exceeds the ${(MAX_FILE_SIZE_BYTES / 1024 / 1024).toFixed(0)} MB limit.`,
        });
      }
      if (err.code === "LIMIT_FILE_COUNT") {
        return res.status(400).json({ error: `Maximum ${MAX_FILES} files per conversion.` });
      }
      return res.status(400).json({ error: err.message });
    }
    return next(err);
  });
}

router.post("/", handleUpload, async (req, res) => {
  const from = String(req.body?.from || "").trim().toLowerCase();
  const to = String(req.body?.to || "").trim().toLowerCase();
  const files = req.files || [];

  if (!from || !to) {
    return res.status(400).json({ error: "Missing source or destination format." });
  }
  if (!files.length) {
    return res.status(400).json({ error: "No files were uploaded." });
  }
  if (!supportedConversion(from, to)) {
    return res.status(422).json({
      error: `${from.toUpperCase()} to ${to.toUpperCase()} is not a supported TraceX conversion.`,
    });
  }

  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "tracex-convert-"));

  try {
    // Special multi-file PDF merge operation.
    if (from === "pdf" && to === "merge") {
      if (files.length < 2) {
        return res.status(400).json({ error: "Upload at least 2 PDF files to merge." });
      }
      const inputPaths = [];
      for (let i = 0; i < files.length; i += 1) {
        const detected = ext(files[i].originalname);
        if (detected !== "pdf") {
          throw new Error(`${files[i].originalname} is not a PDF file.`);
        }
        const filePath = path.join(workDir, `merge-${i}.pdf`);
        await fs.writeFile(filePath, files[i].buffer);
        inputPaths.push(filePath);
      }
      const outputName = "tracex-merged.pdf";
      const outputPath = path.join(workDir, outputName);
      await run("pdfunite", [...inputPaths, outputPath], { timeout: EXEC_TIMEOUT_MS });
      res.setHeader("Content-Type", mimeFor("pdf"));
      res.setHeader("Content-Disposition", `attachment; filename="${outputName}"`);
      return res.send(await fs.readFile(outputPath));
    }

    const results = [];
    for (let i = 0; i < files.length; i += 1) {
      const file = files[i];
      const detected = ext(file.originalname);
      if (detected !== from && !(from === "jpg" && detected === "jpeg")) {
        throw new Error(
          `${file.originalname} does not match the selected input format ${from.toUpperCase()}.`
        );
      }
      results.push(await convertOne(file, i, from, to, workDir));
    }

    const expanded = [];
    for (const result of results) {
      if (result.archive) {
        for (const itemPath of result.paths) {
          expanded.push({ path: itemPath, name: path.basename(itemPath) });
        }
      } else {
        expanded.push({ path: result.path, name: result.name, format: result.format });
      }
    }

    if (expanded.length === 0) {
      throw new Error("Conversion produced no output files.");
    }

    let outputPath;
    let outputName;
    let outputFormat;

    if (expanded.length === 1) {
      outputPath = expanded[0].path;
      outputName = safeName(expanded[0].name, `output.${to}`);
      outputFormat = expanded[0].format || to;
    } else {
      const firstBase = safeName(
        path.basename(files[0].originalname, path.extname(files[0].originalname)),
        "converted"
      );
      outputName = `${firstBase}-${to}-files.zip`;
      outputPath = path.join(workDir, outputName);
      await zipFiles(expanded, outputPath);
      outputFormat = "zip";
    }

    res.setHeader("Content-Type", mimeFor(outputFormat));
    res.setHeader("Content-Disposition", `attachment; filename="${outputName}"`);
    return res.send(await fs.readFile(outputPath));
  } catch (error) {
    if (error?.code === "ENOENT") {
      return res.status(503).json({
        error: `Required server conversion engine is not installed on this host (${error.path || "binary missing"}).`,
      });
    }
    const message = error instanceof Error ? error.message : "Conversion failed.";
    return res.status(422).json({ error: message });
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
});

export default router;
