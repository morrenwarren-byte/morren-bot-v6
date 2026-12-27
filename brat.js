const sharp = require('sharp');

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/**
 * Pecah satu kata yang terlalu panjang agar tidak keluar kotak stiker
 */
function splitLongWord(word, maxChars) {
  const chunks = [];
  let i = 0;
  while (i < word.length) {
    chunks.push(word.slice(i, i + maxChars));
    i += maxChars;
  }
  return chunks;
}

/**
 * Word-wrap teks sesuai batas karakter per baris
 */
function wrapText(text, maxChars) {
  const safeMax = Math.max(2, maxChars);
  const paragraphs = text.split(/\r?\n/);
  const lines = [];

  for (const para of paragraphs) {
    const trimmed = para.trim();
    if (!trimmed) {
      lines.push('');
      continue;
    }
    const words = trimmed.split(/\s+/);
    let current = '';

    for (const word of words) {
      if (word.length > safeMax) {
        if (current) {
          lines.push(current);
          current = '';
        }
        const parts = splitLongWord(word, safeMax);
        for (let p = 0; p < parts.length - 1; p++) {
          lines.push(parts[p]);
        }
        current = parts[parts.length - 1];
      } else if (!current) {
        current = word;
      } else if (current.length + 1 + word.length <= safeMax) {
        current += ' ' + word;
      } else {
        lines.push(current);
        current = word;
      }
    }
    if (current) lines.push(current);
  }

  return lines;
}

/**
 * Cari ukuran font terbesar agar teks pas di kanvas 512x512 tanpa terpotong
 */
function calculateBestLayout(text, boxWidth, boxHeight, widthFactor = 0.56, lineHeight = 1.15) {
  const cleaned = text.trim() || 'haloo';
  const maxFont = 132;
  const minFont = 14;

  for (let fontSize = maxFont; fontSize >= minFont; fontSize -= 2) {
    const maxChars = Math.floor(boxWidth / (fontSize * widthFactor));
    const lines = wrapText(cleaned, maxChars);
    const totalHeight = lines.length * fontSize * lineHeight;
    const longestLine = Math.max(...lines.map((l) => l.length));
    const estimatedWidth = longestLine * fontSize * widthFactor;

    if (totalHeight <= boxHeight && estimatedWidth <= boxWidth) {
      return { fontSize, lines, lineHeight };
    }
  }

  const fallbackFont = 14;
  const fallbackChars = Math.floor(boxWidth / (fallbackFont * widthFactor));
  return {
    fontSize: fallbackFont,
    lines: wrapText(cleaned, fallbackChars).slice(0, 26),
    lineHeight,
  };
}

/**
 * Generate buffer stiker WebP 512x512 gaya .brat
 * Default: background putih (#FFFFFF), tulisan hitam (#000000), auto-fit!
 */
const emojiCache = new Map();
const axiosLib = require('axios');

const EMOJI_RE = /(\p{Extended_Pictographic}(?:\uFE0F|\u200D\p{Extended_Pictographic})*)/gu;

function emojiToCodepoint(emoji) {
  const cps = [];
  for (const ch of emoji) {
    const cp = ch.codePointAt(0);
    if (cp === 0xfe0f && !emoji.includes('\u200d')) continue;
    cps.push(cp.toString(16));
  }
  return cps.join('-');
}

async function fetchEmojiPng(emoji, px) {
  const code = emojiToCodepoint(emoji);
  const cacheKey = `${code}`;
  let raw = emojiCache.get(cacheKey);
  if (!raw) {
    const urls = [
      `https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/${code}.png`,
      `https://cdn.jsdelivr.net/gh/twitter/twemoji@14.0.2/assets/72x72/${code.replace(/-fe0f/g, '')}.png`,
    ];
    for (const u of urls) {
      try {
        const res = await axiosLib.get(u, { responseType: 'arraybuffer', timeout: 5000 });
        raw = Buffer.from(res.data);
        emojiCache.set(cacheKey, raw);
        break;
      } catch (_) {}
    }
  }
  if (!raw) return null;
  return sharp(raw).resize(px, px, { fit: 'contain', background: { r: 0, g: 0, b: 0, alpha: 0 } }).png().toBuffer();
}

function tokenizeEmojiText(line) {
  const tokens = [];
  let last = 0;
  EMOJI_RE.lastIndex = 0;
  let m;
  while ((m = EMOJI_RE.exec(line)) !== null) {
    if (m.index > last) tokens.push({ type: 'text', value: line.slice(last, m.index) });
    tokens.push({ type: 'emoji', value: m[0] });
    last = m.index + m[0].length;
  }
  if (last < line.length) tokens.push({ type: 'text', value: line.slice(last) });
  return tokens;
}

function visualLength(str) {
  return str.replace(EMOJI_RE, 'WW').length;
}

async function createBratSticker(text, options = {}) {
  const size = 512;
  const padding = options.padding ?? 28;
  const boxWidth = size - padding * 2;
  const boxHeight = size - padding * 2;

  const bg = options.bg || '#FFFFFF';
  const fg = options.fg || '#000000';
  const align = options.align || 'left'; // Model 6581.png: rata kiri atas
  const weight = options.weight || '500';
  const fontStyle = options.italic ? 'italic' : 'normal';
  const transform = options.upper ? text.toUpperCase() : options.lower ? text.toLowerCase() : text;
  const blur = options.blur || 0;

  const cleaned = (transform || 'haloo').trim();
  const widthFactor = 0.56;
  const lineHeight = 1.12;
  let fontSize = 18;
  let lines = [cleaned];

  for (let fs = 128; fs >= 18; fs -= 2) {
    const maxChars = Math.max(2, Math.floor(boxWidth / (fs * widthFactor)));
    const candidate = wrapText(cleaned, maxChars);
    const totalH = candidate.length * fs * lineHeight;
    const longest = Math.max(...candidate.map((l) => visualLength(l)));
    if (totalH <= boxHeight && longest * fs * widthFactor <= boxWidth) {
      fontSize = fs;
      lines = candidate;
      break;
    }
  }

  const stepY = fontSize * lineHeight;
  const totalHeight = lines.length * stepY;
  // Default model 6581.png: menempel rapi di bagian atas
  const startY = options.vCenter
    ? (size - totalHeight) / 2 + fontSize * 0.85
    : padding + fontSize * 0.88;

  const svgParts = [];
  const composites = [];
  const emojiPx = Math.round(fontSize * 1.02);

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx];
    const y = startY + idx * stepY;
    const tokens = tokenizeEmojiText(line);

    // Hitung lebar estimasi baris agar align left/center akurat
    let estW = 0;
    for (const tk of tokens) {
      estW += tk.type === 'emoji' ? emojiPx + Math.round(fontSize * 0.08) : tk.value.length * fontSize * widthFactor;
    }
    let curX = align === 'center' ? Math.max(padding, (size - estW) / 2) : padding;

    for (const tk of tokens) {
      if (tk.type === 'text') {
        if (!tk.value) continue;
        svgParts.push(
          `<text x="${curX.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="start" fill="${fg}" font-family="Liberation Sans, DejaVu Sans, Noto Color Emoji, Arial, sans-serif" font-size="${fontSize}" font-weight="${weight}" font-style="${fontStyle}" letter-spacing="-0.02em">${escapeXml(tk.value)}</text>`
        );
        curX += tk.value.length * fontSize * widthFactor;
      } else {
        const pngBuf = await fetchEmojiPng(tk.value, emojiPx);
        if (pngBuf) {
          const top = Math.max(0, Math.min(size - emojiPx, Math.round(y - fontSize * 0.84)));
          const left = Math.max(0, Math.min(size - emojiPx, Math.round(curX)));
          composites.push({ input: pngBuf, top, left });
        } else {
          svgParts.push(
            `<text x="${curX.toFixed(1)}" y="${y.toFixed(1)}" text-anchor="start" font-family="Noto Color Emoji, DejaVu Sans" font-size="${fontSize}">${escapeXml(tk.value)}</text>`
          );
        }
        curX += emojiPx + Math.round(fontSize * 0.08);
      }
    }
  }

  const filterDef =
    blur > 0
      ? `<defs><filter id="b"><feGaussianBlur stdDeviation="${blur}" /></filter></defs>`
      : '';
  const groupAttr = blur > 0 ? ' filter="url(#b)"' : '';

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" xmlns="http://www.w3.org/2000/svg">
  ${filterDef}
  <rect width="${size}" height="${size}" fill="${bg}" />
  <g${groupAttr}>
  ${svgParts.join('\n  ')}
  </g>
</svg>`;

  let pipeline = sharp(Buffer.from(svg)).resize(512, 512);
  if (composites.length > 0) {
    pipeline = pipeline.composite(composites);
  }
  return pipeline.webp({ quality: 92 }).toBuffer();
}

/**
 * Konversi gambar biasa (buffer jpg/png) menjadi stiker WebP 512x512
 */
async function imageToSticker(inputBuffer, options = {}) {
  const fit = options.crop ? 'cover' : 'contain';
  return sharp(inputBuffer)
    .resize(512, 512, {
      fit,
      background: { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .webp({ quality: 88 })
    .toBuffer();
}

/**
 * Konversi stiker WebP kembali menjadi PNG
 */
async function stickerToImage(webpBuffer) {
  return sharp(webpBuffer).png().toBuffer();
}


const IQC_THEMES = {
  hijau:    { name: 'Hijau',         bg: '#E7FFDB', bubble: '#D9FDD3', fg: '#111B21', sub: '#667781', dark: false },
  pink:     { name: 'Pink',          bg: '#FFF0F5', bubble: '#FFD6E7', fg: '#2D1422', sub: '#7A4B63', dark: false },
  biru:     { name: 'Biru',          bg: '#EAF4FF', bubble: '#CFE7FF', fg: '#0F2540', sub: '#4E6B8A', dark: false },
  ungu:     { name: 'Ungu',          bg: '#F3EEFF', bubble: '#E2D4FF', fg: '#241442', sub: '#6A5491', dark: false },
  pantai:   { name: 'Pantai',        bg: '#FFF8E8', bubble: '#D5F5F0', fg: '#13313B', sub: '#4F7785', dark: false },
  gelap:    { name: 'Gelap Hijau',   bg: '#0B141A', bubble: '#005C4B', fg: '#E9EDEF', sub: '#AEBAC1', dark: true },
  navy:     { name: 'Gelap Biru',    bg: '#0A1020', bubble: '#1E3A5F', fg: '#E8F0FE', sub: '#9FB3CE', dark: true },
  merah:    { name: 'Gelap Merah',   bg: '#1A0B0E', bubble: '#5C1A24', fg: '#FEECEC', sub: '#CFA5AB', dark: true },
  magenta:  { name: 'Gelap Magenta', bg: '#1A0B1E', bubble: '#5A1B66', fg: '#FBEAFE', sub: '#CEA7D6', dark: true },
  malam:    { name: 'Malam',         bg: '#0E0E12', bubble: '#22242C', fg: '#F3F4F6', sub: '#9CA3AF', dark: true },
};

/**
 * Render gambar bubble chat ala iPhone Quoted Chat (IQC) dengan status bar, tail bubble, dan kutipan opsional
 */
async function createIqcImage(text, themeKey = 'hijau', timeStr = '01.21', incoming = false, quoteText = '', quoteAuthor = '') {
  const theme = IQC_THEMES[themeKey] || IQC_THEMES.hijau;
  const W = 720;
  const lines = wrapText(text.trim() || 'halo kamu!', 31).slice(0, 14);
  const qLines = quoteText ? wrapText(quoteText.trim(), 34).slice(0, 3) : [];
  const lineH = 38;
  const bubblePadX = 28;
  const bubblePadY = 22;
  const quoteH = qLines.length ? qLines.length * 26 + 44 : 0;
  const longest = Math.max(...lines.map((l) => l.length), ...qLines.map((l) => l.length), 8);
  const bubbleW = Math.min(580, Math.max(250, longest * 16 + bubblePadX * 2 + 54));
  const bubbleH = quoteH + lines.length * lineH + bubblePadY * 2 + 26;
  const statusBarH = 64;
  const H = Math.max(320, statusBarH + bubbleH + 120);

  const bx = incoming ? 52 : W - bubbleW - 52;
  const by = statusBarH + Math.round((H - statusBarH - bubbleH) / 2);

  // Subtle status bar (iPhone style)
  const barFg = theme.dark ? '#F4F4F5' : '#18181B';
  const statusSvg = `
    <text x="48" y="42" fill="${barFg}" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="22" font-weight="700">${escapeXml(timeStr)}</text>
    <rect x="${W - 86}" y="26" width="38" height="19" rx="5" fill="none" stroke="${barFg}" stroke-width="2" />
    <rect x="${W - 83}" y="29" width="27" height="13" rx="3" fill="${barFg}" />
    <rect x="${W - 46}" y="31" width="3" height="9" rx="1" fill="${barFg}" />
  `;

  // Optional quoted reply box inside bubble
  let quoteSvg = '';
  let textStartY = by + bubblePadY + 26;
  if (qLines.length) {
    const qBg = theme.dark ? 'rgba(255,255,255,0.09)' : 'rgba(0,0,0,0.06)';
    const qAccent = theme.dark ? '#34D399' : '#059669';
    const qBoxY = by + 16;
    const qBoxH = qLines.length * 26 + 34;
    const authorLabel = escapeXml(quoteAuthor || 'Balasan');
    const qTspans = qLines
      .map((l, i) => `<text x="${bx + 30}" y="${qBoxY + 46 + i * 26}" fill="${theme.sub}" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="20">${escapeXml(l)}</text>`)
      .join('\n');
    quoteSvg = `
      <rect x="${bx + 14}" y="${qBoxY}" width="${bubbleW - 28}" height="${qBoxH}" rx="12" fill="${qBg}" />
      <rect x="${bx + 14}" y="${qBoxY}" width="5" height="${qBoxH}" rx="2" fill="${qAccent}" />
      <text x="${bx + 30}" y="${qBoxY + 22}" fill="${qAccent}" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="18" font-weight="700">${authorLabel}</text>
      ${qTspans}
    `;
    textStartY = qBoxY + qBoxH + 34;
  }

  // Message bubble tail triangle
  const tailSvg = incoming
    ? `<path d="M ${bx + 2} ${by + bubbleH - 28} L ${bx - 16} ${by + bubbleH - 12} L ${bx + 8} ${by + bubbleH - 10} Z" fill="${theme.bubble}" />`
    : `<path d="M ${bx + bubbleW - 2} ${by + bubbleH - 28} L ${bx + bubbleW + 16} ${by + bubbleH - 12} L ${bx + bubbleW - 8} ${by + bubbleH - 10} Z" fill="${theme.bubble}" />`;

  const tspans = lines
    .map((line, i) => `<text x="${bx + bubblePadX}" y="${textStartY + i * lineH}" fill="${theme.fg}" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="28" font-weight="500">${escapeXml(line)}</text>`)
    .join('\n  ');

  const ticks = incoming ? '' : ' ✓✓';
  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
  <rect width="${W}" height="${H}" fill="${theme.bg}" />
  ${statusSvg}
  ${tailSvg}
  <rect x="${bx}" y="${by}" width="${bubbleW}" height="${bubbleH}" rx="24" ry="24" fill="${theme.bubble}" />
  ${quoteSvg}
  ${tspans}
  <text x="${bx + bubbleW - 24}" y="${by + bubbleH - 18}" text-anchor="end" fill="${theme.sub}" font-family="DejaVu Sans, Liberation Sans, Arial, sans-serif" font-size="18">${escapeXml(timeStr + ticks)}</text>
</svg>`;

  return sharp(Buffer.from(svg)).png().toBuffer();
}


const { execFile } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

/**
 * Konversi video menjadi stiker WebP animasi 512x512 (maks 7 detik) + ekstrak audio MP3/OGG via ffmpeg
 */
function videoToAnimatedSticker(videoBuffer) {
  return new Promise((resolve, reject) => {
    const id = `morren_${Date.now()}_${Math.floor(Math.random() * 10000)}`;
    const tmpDir = os.tmpdir();
    const inFile = path.join(tmpDir, `${id}.mp4`);
    const outWebp = path.join(tmpDir, `${id}.webp`);
    const outAudio = path.join(tmpDir, `${id}.mp3`);

    fs.writeFileSync(inFile, videoBuffer);

    const webpArgs = [
      '-y', '-i', inFile, '-t', '7',
      '-vf', 'scale=512:512:force_original_aspect_ratio=decrease,fps=15,pad=512:512:(ow-iw)/2:(oh-ih)/2:color=0x00000000',
      '-vcodec', 'libwebp', '-lossless', '0', '-q:v', '60', '-loop', '0', '-an', '-vsync', '0',
      outWebp,
    ];

    execFile('ffmpeg', webpArgs, { timeout: 30000 }, (err) => {
      if (err) {
        cleanup();
        return reject(new Error('Gagal memproses video ke stiker (pastikan ffmpeg tersedia): ' + err.message));
      }
      const stickerBuf = fs.existsSync(outWebp) ? fs.readFileSync(outWebp) : null;
      if (!stickerBuf) {
        cleanup();
        return reject(new Error('Output stiker kosong.'));
      }

      // Ekstrak audio (jika video memiliki suara)
      const audioArgs = ['-y', '-i', inFile, '-t', '7', '-vn', '-acodec', 'libmp3lame', '-q:a', '4', outAudio];
      execFile('ffmpeg', audioArgs, { timeout: 15000 }, (audErr) => {
        const audioBuf = !audErr && fs.existsSync(outAudio) && fs.statSync(outAudio).size > 256
          ? fs.readFileSync(outAudio)
          : null;
        cleanup();
        resolve({ stickerBuf, audioBuf });
      });
    });

    function cleanup() {
      for (const f of [inFile, outWebp, outAudio]) {
        try { if (fs.existsSync(f)) fs.unlinkSync(f); } catch (_) {}
      }
    }
  });
}


/**
 * Generate gambar IQC gaya iOS Long-Press Menu (persis referensi 6593.jpg)
 * - Background gelap blur
 * - Bar reaksi emoji Twemoji full-color di atas bubble
 * - Bubble pesan dengan TEKS SESUAI USER + jam (otomatis WIB atau kustom teks|jam)
 * - Menu aksi iOS: Beri Bintang, Balas, Teruskan, Salin, Ucapkan, Laporkan, Hapus
 */
async function createIqcIosMenu(text, customTime = '') {
  const W = 720;
  const H = 1280;
  const cleanText = String(text || 'haloo').trim();
  const timeText =
    String(customTime || '').trim() ||
    new Date().toLocaleTimeString('id-ID', { timeZone: 'Asia/Jakarta', hour: '2-digit', minute: '2-digit', hour12: false }).replace('.', ':');

  // Wrap teks pesan user
  const maxChars = 24;
  const lines = wrapText(cleanText, maxChars).slice(0, 6);
  const fontSize = 36;
  const lineH = 46;
  const bubblePadX = 28;
  const bubblePadY = 20;
  const longest = Math.max(...lines.map((l) => l.length), 6);
  const bubbleW = Math.max(260, Math.min(600, Math.round(longest * 20.5 + bubblePadX * 2 + 56)));
  const bubbleH = Math.max(112, lines.length * lineH + bubblePadY * 2 + 24);

  const rx = 24;
  const barY = 300;
  const barW = 636;
  const barH = 104;
  const bubbleY = barY + barH + 34;
  const menuY = bubbleY + bubbleH + 28;
  const menuW = 540;
  const rowH = 74;

  const menuItems = [
    { label: 'Beri Bintang', color: '#FFFFFF', icon: '<path d="M12 2l3.09 6.26L22 9.27l-5 4.87L18.18 22 12 18.56 5.82 22 7 14.14l-5-4.87 6.91-1.01L12 2z" fill="none" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round"/>' },
    { label: 'Balas', color: '#FFFFFF', icon: '<path d="M9 17l-5-5 5-5M4 12h11a5 5 0 0 1 5 5v2" fill="none" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' },
    { label: 'Teruskan', color: '#FFFFFF', icon: '<path d="M15 17l5-5-5-5M20 12H9a5 5 0 0 0-5 5v2" fill="none" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' },
    { label: 'Salin', color: '#FFFFFF', icon: '<rect x="9" y="9" width="11" height="11" rx="2" fill="none" stroke="#FFFFFF" stroke-width="1.8"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" fill="none" stroke="#FFFFFF" stroke-width="1.8"/>' },
    { label: 'Ucapkan', color: '#FFFFFF', icon: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" fill="none" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round"/>' },
    { label: 'Laporkan', color: '#FFFFFF', icon: '<path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z" fill="none" stroke="#FFFFFF" stroke-width="1.8" stroke-linejoin="round"/><line x1="12" y1="9" x2="12" y2="13" stroke="#FFFFFF" stroke-width="1.8" stroke-linecap="round"/><circle cx="12" cy="17" r="1" fill="#FFFFFF"/>' },
    { label: 'Hapus', color: '#FF453A', icon: '<polyline points="3 6 5 6 21 6" fill="none" stroke="#FF453A" stroke-width="1.8" stroke-linecap="round"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6m5 0V4h4v2" fill="none" stroke="#FF453A" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/>' },
  ];
  const menuH = menuItems.length * rowH;

  const textSvgLines = lines
    .map((ln, idx) => `<text x="${rx + bubblePadX}" y="${bubbleY + bubblePadY + 34 + idx * lineH}" fill="#FFFFFF" font-family="Liberation Sans, DejaVu Sans, Noto Color Emoji, Arial, sans-serif" font-size="${fontSize}" font-weight="400">${escapeXml(ln)}</text>`)
    .join('\n  ');

  const menuSvgRows = menuItems
    .map((item, idx) => {
      const y = menuY + idx * rowH;
      const divider = idx < menuItems.length - 1
        ? `<line x1="${rx}" y1="${y + rowH}" x2="${rx + menuW}" y2="${y + rowH}" stroke="rgba(255,255,255,0.12)" stroke-width="1"/>`
        : '';
      return `
      <text x="${rx + 26}" y="${y + 47}" fill="${item.color}" font-family="Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="31" font-weight="400">${escapeXml(item.label)}</text>
      <g transform="translate(${rx + menuW - 58}, ${y + 21}) scale(1.35)">${item.icon}</g>
      ${divider}`;
    })
    .join('\n');

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0b1514"/>
      <stop offset="50%" stop-color="#111618"/>
      <stop offset="100%" stop-color="#080d0e"/>
    </linearGradient>
    <radialGradient id="glow1" cx="72%" cy="18%" r="48%">
      <stop offset="0%" stop-color="rgba(0,128,105,0.38)"/>
      <stop offset="100%" stop-color="rgba(0,128,105,0)"/>
    </radialGradient>
    <radialGradient id="glow2" cx="25%" cy="62%" r="45%">
      <stop offset="0%" stop-color="rgba(18,78,68,0.28)"/>
      <stop offset="100%" stop-color="rgba(18,78,68,0)"/>
    </radialGradient>
  </defs>
  <rect width="${W}" height="${H}" fill="url(#bgGrad)"/>
  <rect width="${W}" height="${H}" fill="url(#glow1)"/>
  <rect width="${W}" height="${H}" fill="url(#glow2)"/>

  <!-- Emoji Reaction Bar -->
  <rect x="${rx}" y="${barY}" width="${barW}" height="${barH}" rx="52" fill="#2c2c2e" fill-opacity="0.96"/>

  <!-- User Message Bubble -->
  <rect x="${rx}" y="${bubbleY}" width="${bubbleW}" height="${bubbleH}" rx="28" fill="#262628"/>
  ${textSvgLines}
  <text x="${rx + bubbleW - 22}" y="${bubbleY + bubbleH - 16}" text-anchor="end" fill="#8e8e93" font-family="Liberation Sans, DejaVu Sans, Arial, sans-serif" font-size="22">${escapeXml(timeText)}</text>

  <!-- iOS Long-Press Context Menu -->
  <rect x="${rx}" y="${menuY}" width="${menuW}" height="${menuH}" rx="26" fill="#262628" fill-opacity="0.96"/>
  ${menuSvgRows}
</svg>`;

  const reactEmojis = ['👍', '❤️', '😂', '😮', '😢', '🙏'];
  const composites = [];
  const eSize = 56;
  const gap = 36;
  const startEx = rx + 42;
  const eTop = barY + Math.round((barH - eSize) / 2);

  for (let i = 0; i < reactEmojis.length; i++) {
    const buf = await fetchEmojiPng(reactEmojis[i], eSize);
    if (buf) {
      composites.push({ input: buf, left: startEx + i * (eSize + gap), top: eTop });
    }
  }

  let pipe = sharp(Buffer.from(svg)).resize(W, H);
  if (composites.length > 0) pipe = pipe.composite(composites);
  return pipe.jpeg({ quality: 92 }).toBuffer();
}

module.exports = {
  createIqcIosMenu,
  createBratSticker,
  imageToSticker,
  stickerToImage,
  videoToAnimatedSticker,
  calculateBestLayout,
  createIqcImage,
  IQC_THEMES,
};
