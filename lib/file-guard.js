'use strict';

const fs = require('node:fs');
const {
  DEFAULT_EXCLUDE_PATTERNS,
  BINARY_EXTENSIONS,
  getFileGuardConfig,
  estimateTokens,
  isBinaryExtension,
  normalizePathKey,
  isInsideWorkspace,
  toDisplayRelativePath,
  isExcludedPath,
  isRefactorCandidate,
  extractToolFilePath,
} = require('./file-guard-paths');
const {
  scanWorkspaceLargeFiles: scanWorkspaceLargeFilesImpl,
  clearFileGuardEntry,
  reconcileFileGuardState: reconcileFileGuardStateImpl,
} = require('./file-guard-scan');

const CHUNK_SIZE = 64 * 1024;
const MAX_INSPECT_BYTES = 2 * 1024 * 1024;

/**
 * Inspect a text file's lines and estimated tokens safely (capped read for huge files).
 */
function inspectFileSize(filePath, { fastSkipBelowTokens = 0 } = {}) {
  if (!filePath || isBinaryExtension(filePath)) return null;
  let st;
  try {
    st = fs.statSync(filePath);
    if (!st.isFile()) return null;
  } catch {
    return null;
  }

  // Upper bound: even Cyrillic UTF-8 is <= ~0.35 tok/byte, so bytes < tokens * 2.4 cannot exceed tokens
  if (fastSkipBelowTokens > 0 && st.size < fastSkipBelowTokens * 2.4) {
    return {
      filePath,
      bytes: st.size,
      lines: 0,
      estimatedTokens: Math.ceil(st.size / 3.8),
      isExact: false,
      fastSkipped: true,
    };
  }

  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const readLen = Math.min(st.size, MAX_INSPECT_BYTES);
    const buf = Buffer.allocUnsafe(readLen);
    const bytesRead = fs.readSync(fd, buf, 0, readLen, 0);
    const slice = buf.subarray(0, bytesRead);

    // Binary content guard (check for NUL bytes in first 1024 bytes)
    const probeLen = Math.min(slice.length, 1024);
    for (let i = 0; i < probeLen; i++) {
      if (slice[i] === 0) return null;
    }

    const text = slice.toString('utf8');
    const sampleTokens = estimateTokens(text);
    let sampleLines = text.length > 0 ? 1 : 0;
    for (let i = 0; i < text.length; i++) {
      if (text.charCodeAt(i) === 10) sampleLines++;
    }
    if (text.endsWith('\n') && sampleLines > 1) {
      sampleLines--;
    }

    if (bytesRead >= st.size) {
      return {
        filePath,
        bytes: st.size,
        lines: sampleLines,
        estimatedTokens: sampleTokens,
        isExact: true,
        fastSkipped: false,
      };
    }

    const ratio = st.size / Math.max(1, bytesRead);
    return {
      filePath,
      bytes: st.size,
      lines: Math.max(sampleLines, Math.round(sampleLines * ratio)),
      estimatedTokens: Math.max(sampleTokens, Math.round(sampleTokens * ratio)),
      isExact: false,
      fastSkipped: false,
    };
  } catch {
    return null;
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

/**
 * Evaluate a `read_file` PreToolUse call and compute whether it must be clamped or denied
 * so a single read never consumes more than `maxReadTokens`.
 */
function evaluateReadFileGuard(args, config, workspacePaths = []) {
  const fg = getFileGuardConfig(config);
  if (!fg.enabled || !fg.enforceReadLimit) {
    return { action: 'allow' };
  }

  const filePath = extractToolFilePath(args);
  if (!filePath || isBinaryExtension(filePath)) {
    return { action: 'allow' };
  }

  // ByteOffset means the caller is already paginating a truncated byte chunk — don't break it.
  if (Number(args?.ByteOffset) > 0) {
    return { action: 'allow' };
  }

  let st;
  try {
    st = fs.statSync(filePath);
    if (!st.isFile()) return { action: 'allow' };
  } catch {
    return { action: 'allow' };
  }

  // Fast-path: small files cannot exceed maxReadTokens
  if (st.size < fg.maxReadTokens * 2.4) {
    return { action: 'allow' };
  }

  const startLine = Math.max(1, Number(args?.StartLine) || 1);
  const hasExplicitEnd = args?.EndLine !== undefined && args?.EndLine !== null && Number(args.EndLine) > 0;
  const requestedEnd = hasExplicitEnd ? Math.max(startLine, Number(args.EndLine)) : Infinity;

  let fd;
  try {
    fd = fs.openSync(filePath, 'r');
    const chunkBuf = Buffer.allocUnsafe(CHUNK_SIZE);
    let filePos = 0;
    let leftover = '';
    let currentLineNum = 1;

    let firstSliceLineTokens = 0;
    let sliceTokens = 0;
    let sliceBytes = 0;
    let lastFittingLine = startLine - 1;
    let exceeded = false;
    let reachedRequestedEnd = false;
    let reachedEof = false;
    let totalSampleBytes = 0;
    let totalSampleTokens = 0;
    let totalSampleLines = 0;
    let checkedBinary = false;

    const processLine = (lineText) => {
      totalSampleLines++;
      const lineBytes = Buffer.byteLength(lineText, 'utf8') + 1;
      const lineTok = estimateTokens(lineText) + 1;
      totalSampleBytes += lineBytes;
      totalSampleTokens += lineTok;

      if (currentLineNum >= startLine && currentLineNum <= requestedEnd) {
        if (currentLineNum === startLine) {
          firstSliceLineTokens = lineTok;
        }
        if (sliceTokens + lineTok <= fg.maxReadTokens) {
          sliceTokens += lineTok;
          sliceBytes += lineBytes;
          lastFittingLine = currentLineNum;
        } else {
          exceeded = true;
        }
      }

      if (currentLineNum >= requestedEnd) {
        reachedRequestedEnd = true;
      }
      currentLineNum++;
    };

    while (filePos < st.size) {
      const bytesRead = fs.readSync(fd, chunkBuf, 0, CHUNK_SIZE, filePos);
      if (bytesRead <= 0) {
        reachedEof = true;
        break;
      }
      filePos += bytesRead;

      if (!checkedBinary) {
        checkedBinary = true;
        const probe = Math.min(bytesRead, 1024);
        for (let i = 0; i < probe; i++) {
          if (chunkBuf[i] === 0) {
            return { action: 'allow' };
          }
        }
      }

      const chunkStr = leftover + chunkBuf.subarray(0, bytesRead).toString('utf8');
      const parts = chunkStr.split('\n');
      leftover = parts.pop() || '';

      for (const line of parts) {
        processLine(line);
        if (exceeded || reachedRequestedEnd) break;
      }

      if (exceeded || reachedRequestedEnd) break;
      if (filePos >= st.size) {
        reachedEof = true;
        break;
      }
      // Safety cap so scanning past StartLine on a gigantic file never stalls hook timeout
      if (filePos >= MAX_INSPECT_BYTES && currentLineNum < startLine) {
        return { action: 'allow' };
      }
    }

    if (!exceeded && !reachedRequestedEnd && leftover.length > 0) {
      processLine(leftover);
    }

    if (!exceeded) {
      return { action: 'allow' };
    }

    const tokPerByte = totalSampleBytes > 0 ? totalSampleTokens / totalSampleBytes : 1 / 3.8;
    const linesPerByte = totalSampleBytes > 0 ? totalSampleLines / totalSampleBytes : 1 / 40;
    const estimatedTotalTokens = Math.max(
      totalSampleTokens,
      Math.round(st.size * tokPerByte)
    );
    const estimatedTotalLines = reachedEof
      ? totalSampleLines
      : Math.max(totalSampleLines, Math.round(st.size * linesPerByte));

    const isCandidate = isRefactorCandidate(filePath, workspacePaths, config);
    const relPath = toDisplayRelativePath(filePath, workspacePaths);

    // Edge case: even a SINGLE line exceeds maxReadTokens (e.g. minified bundle / giant single-line JSON)
    if (lastFittingLine < startLine) {
      const reason =
        `[Context Monitor] Line ${startLine} of "${relPath}" is ~${firstSliceLineTokens} tokens (exceeds single-read budget ${fg.maxReadTokens}). ` +
        `Avoid reading minified or single-line giant files directly; inspect specific fields with a short script or use ByteOffset.`;
      return {
        action: 'deny',
        reason,
        stats: {
          filePath,
          relPath,
          startLine,
          safeEndLine: startLine,
          sliceTokens: firstSliceLineTokens,
          estimatedTotalTokens,
          estimatedTotalLines,
          maxReadTokens: fg.maxReadTokens,
          maxFileTokens: fg.maxFileTokens,
          isCandidate,
        },
      };
    }

    return {
      action: 'overwrite',
      overwrite: {
        StartLine: startLine,
        EndLine: lastFittingLine,
      },
      stats: {
        filePath,
        relPath,
        startLine,
        safeEndLine: lastFittingLine,
        sliceTokens,
        estimatedTotalTokens,
        estimatedTotalLines,
        maxReadTokens: fg.maxReadTokens,
        maxFileTokens: fg.maxFileTokens,
        isCandidate,
      },
    };
  } catch {
    return { action: 'allow' };
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd);
      } catch {
        // ignore
      }
    }
  }
}

function scanWorkspaceLargeFiles(rootDir, config, opts = {}) {
  return scanWorkspaceLargeFilesImpl(rootDir, config, { ...opts, inspectFileSize });
}

function reconcileFileGuardState(state, config) {
  return reconcileFileGuardStateImpl(state, config, inspectFileSize);
}

module.exports = {
  DEFAULT_EXCLUDE_PATTERNS,
  BINARY_EXTENSIONS,
  getFileGuardConfig,
  estimateTokens,
  isBinaryExtension,
  normalizePathKey,
  isInsideWorkspace,
  toDisplayRelativePath,
  isExcludedPath,
  isRefactorCandidate,
  extractToolFilePath,
  inspectFileSize,
  evaluateReadFileGuard,
  scanWorkspaceLargeFiles,
  clearFileGuardEntry,
  reconcileFileGuardState,
};
