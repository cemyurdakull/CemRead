import fs from 'node:fs';
import path from 'node:path';

// ---------------------------------------------------------------------------
// 1. Global Vocabulary Store ("Kül" — vocabulary.json beside config.json)
// ---------------------------------------------------------------------------
export function loadVocabulary(vocabPath) {
  try {
    if (!fs.existsSync(vocabPath)) return [];
    const parsed = JSON.parse(fs.readFileSync(vocabPath, 'utf8'));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function saveVocabulary(vocabPath, entries) {
  fs.mkdirSync(path.dirname(vocabPath), { recursive: true });
  fs.writeFileSync(vocabPath, JSON.stringify(entries, null, 2), 'utf8');
  return entries;
}

export function upsertVocabularyEntry(vocabPath, entry) {
  const list = loadVocabulary(vocabPath);
  const norm = String(entry.word || '').trim().toLocaleLowerCase('tr-TR');
  if (!norm) return list;

  const existingIdx = list.findIndex((e) => e.normalized === norm);
  const occurrence = {
    bookName: entry.bookName || '',
    filePath: entry.filePath || '',
    pageIndex: Number.isInteger(entry.pageIndex) ? entry.pageIndex : 0,
    context: String(entry.context || '').slice(0, 320),
    annotId: entry.annotId || '',
    date: new Date().toISOString(),
  };

  if (existingIdx !== -1) {
    const item = list[existingIdx];
    if (entry.meaning && entry.meaning.trim()) item.meaning = entry.meaning.trim();
    if (entry.phonetic) item.phonetic = entry.phonetic;
    if (entry.source) item.source = entry.source;
    item.count = (item.count || 1) + 1;
    item.updatedAt = new Date().toISOString();
    item.occurrences = Array.isArray(item.occurrences) ? item.occurrences : [];
    const alreadySameBookPage = item.occurrences.some(
      (o) => o.bookName === occurrence.bookName && o.pageIndex === occurrence.pageIndex && o.annotId === occurrence.annotId,
    );
    if (!alreadySameBookPage) {
      item.occurrences.unshift(occurrence);
      item.occurrences = item.occurrences.slice(0, 20);
    }
  } else {
    list.unshift({
      id: entry.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      word: String(entry.word).trim(),
      normalized: norm,
      meaning: String(entry.meaning || '').trim(),
      phonetic: entry.phonetic || '',
      source: entry.source || 'manual',
      count: 1,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      occurrences: [occurrence],
    });
  }

  return saveVocabulary(vocabPath, list);
}

export function deleteVocabularyEntry(vocabPath, id) {
  const list = loadVocabulary(vocabPath).filter((e) => e.id !== id);
  return saveVocabulary(vocabPath, list);
}

// ---------------------------------------------------------------------------
// 2. API-Less Open Dictionary Lookup (Free Dictionary API + TDK + Wiktionary)
// ---------------------------------------------------------------------------
async function fetchJsonTimeout(url, options = {}, timeoutMs = 8000) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { ...options, signal: controller.signal });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

export async function lookupOpenDictionary(rawWord) {
  const word = String(rawWord || '').trim().replace(/^[.,;:!?()"'“”‘’«»]+|[.,;:!?()"'“”‘’«»]+$/g, '');
  if (!word) return null;

  const hasTurkishChars = /[ğüşöçıİĞÜŞÖÇ]/.test(word);

  // Try TDK first if word looks Turkish
  if (hasTurkishChars) {
    const tdk = await lookupTdk(word);
    if (tdk) return tdk;
  }

  // Try Free Dictionary API (English — zero API key, includes phonetic & definitions)
  const enData = await fetchJsonTimeout(
    `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word.toLowerCase())}`,
    {},
    6500,
  );
  if (Array.isArray(enData) && enData[0]) {
    const entry = enData[0];
    const phonetic = entry.phonetic || (entry.phonetics || []).find((p) => p.text)?.text || '';
    const defs = [];
    for (const m of entry.meanings || []) {
      const firstDef = m.definitions?.[0]?.definition;
      if (firstDef) {
        defs.push(`(${m.partOfSpeech || ''}) ${firstDef}`);
      }
      if (defs.length >= 2) break;
    }
    if (defs.length > 0) {
      return {
        word,
        phonetic,
        meaning: defs.join(' | '),
        source: 'Free Dictionary',
      };
    }
  }

  // Fallback to TDK for Turkish words without special diacritics (e.g., "kalem", "müstakil")
  if (!hasTurkishChars) {
    const tdk = await lookupTdk(word);
    if (tdk) return tdk;
  }

  // Fallback to Turkish Wiktionary REST summary
  const trWiki = await fetchJsonTimeout(
    `https://tr.wiktionary.org/api/rest_v1/page/summary/${encodeURIComponent(word.toLocaleLowerCase('tr-TR'))}`,
    { headers: { 'User-Agent': 'CemRead/1.0' } },
    5500,
  );
  if (trWiki?.extract && !trWiki.extract.includes('bulunamadı')) {
    return {
      word,
      phonetic: '',
      meaning: trWiki.extract.slice(0, 260),
      source: 'Vikisözlük',
    };
  }

  return null;
}

async function lookupTdk(word) {
  const data = await fetchJsonTimeout(
    `https://sozluk.gov.tr/gts?ara=${encodeURIComponent(word.toLocaleLowerCase('tr-TR'))}`,
    { headers: { 'User-Agent': 'CemRead/1.0' } },
    5500,
  );
  if (Array.isArray(data) && data[0]?.anlamlarListe?.length) {
    const defs = data[0].anlamlarListe
      .slice(0, 2)
      .map((a, idx) => `${idx + 1}. ${a.anlam}`)
      .join(' ');
    return {
      word,
      phonetic: '',
      meaning: defs,
      source: 'TDK Sözlük',
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// 3. Optional AI Service: Local Ollama (API-less) + LM Studio/OpenAI-Compat + Gemini
// ---------------------------------------------------------------------------
export async function listOllamaModels(baseUrl = 'http://127.0.0.1:11434') {
  const clean = String(baseUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
  const data = await fetchJsonTimeout(`${clean}/api/tags`, {}, 4500);
  if (!data || !Array.isArray(data.models)) {
    throw new Error(`Ollama'ya bağlanılamadı (${clean}). Ollama çalışıyor mu?`);
  }
  return data.models.map((m) => m.name).filter(Boolean);
}

function buildPrompt(task, text, context, targetLang = 'Türkçe') {
  const cleanText = String(text || '').trim().slice(0, 2500);
  const cleanCtx = String(context || '').trim().slice(0, 800);

  if (task === 'translate') {
    return {
      system: `Sen sade ve akıcı çeviri yapan bir okuma asistanısın. Sadece doğal ${targetLang} çeviriyi yaz; gereksiz giriş veya açıklama ekleme.`,
      user: `Şu metni ${targetLang} diline çevir:\n\n"${cleanText}"`,
    };
  }
  if (task === 'explain') {
    return {
      system: `Sen kitap/makale okurken kenar notu yazan özlü bir asistansın. Kısa, net, anlaşılır ${targetLang} ile en fazla 3-4 cümlede açıkla.`,
      user: `Şu pasajı anlaşılır şekilde yorumla ve açıkla:\n\n"${cleanText}"${cleanCtx && cleanCtx !== cleanText ? `\n\nBağlam: "${cleanCtx}"` : ''}`,
    };
  }
  // task === 'define' (vocabulary word in context)
  return {
    system: `Sen özlü bir sözlük asistanısın. Verilen kelimenin veya terimin geçtiği cümledeki bağlamına göre ${targetLang} karşılığını/anlamını tek veya en fazla iki kısa cümleyle yaz. Sadece anlamı ver.`,
    user: `Kelime: "${cleanText}"${cleanCtx ? `\nGeçtiği cümle: "${cleanCtx}"` : ''}`,
  };
}

function stripReasoningTags(text) {
  return String(text || '')
    .replace(/<think>[\s\S]*?<\/think>/gi, '')
    .trim();
}

export async function runAiTask(aiConfig, { task, text, context }) {
  const provider = aiConfig?.provider || 'off';
  if (provider === 'off') {
    throw new Error('AI asistan kapalı. Ayarlar → AI & Sözlük bölümünden Yerel (Ollama/LM Studio) veya Bulut API seçebilirsin.');
  }

  const targetLang = aiConfig.targetLanguage || 'Türkçe';
  const { system, user } = buildPrompt(task, text, context, targetLang);

  if (provider === 'ollama') {
    const base = String(aiConfig.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '');
    const model = aiConfig.ollamaModel || 'qwen3:8b';
    const callOllama = async (disableThink) => {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 90000);
      try {
        const body = {
          model,
          stream: false,
          keep_alive: '15m',
          options: { temperature: 0.3, num_predict: 420 },
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user },
          ],
        };
        if (disableThink) body.think = false;
        return await fetch(`${base}/api/chat`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
      } finally {
        clearTimeout(timer);
      }
    };

    let res;
    try {
      res = await callOllama(true);
      // Some models (e.g. deepseek-r1) reject think:false with HTTP 400 — retry cleanly without it
      if (res.status === 400) {
        res = await callOllama(false);
      }
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw new Error(`Ollama (${model}) 90 sn içinde yanıt vermedi. Daha hızlı yanıt için daha küçük bir model (örn. qwen3:8b) seçebilirsin.`);
      }
      throw new Error(`Ollama bağlantı hatası (${base}): ${err.message}`);
    }

    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new Error(`Ollama hatası (${res.status}): ${errTxt.slice(0, 160)}`);
    }
    const data = await res.json();
    const out = stripReasoningTags(data?.message?.content);
    if (!out) throw new Error('Ollama boş yanıt döndürdü.');
    return { text: out, provider: `Ollama (${model})` };
  }

  if (provider === 'openai') {
    const base = String(aiConfig.openaiBaseUrl || 'http://127.0.0.1:1234/v1').replace(/\/+$/, '');
    const model = aiConfig.openaiModel || 'local-model';
    const headers = { 'Content-Type': 'application/json' };
    if (aiConfig.apiKey && aiConfig.apiKey.trim()) {
      headers.Authorization = `Bearer ${aiConfig.apiKey.trim()}`;
    }
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify({
        model,
        temperature: 0.3,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
      }),
    });
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new Error(`API hatası (${res.status}): ${errTxt.slice(0, 180)}`);
    }
    const data = await res.json();
    const out = data?.choices?.[0]?.message?.content?.trim();
    if (!out) throw new Error('Model boş yanıt döndürdü.');
    return { text: out, provider: model };
  }

  if (provider === 'gemini') {
    const apiKey = (aiConfig.geminiApiKey || aiConfig.apiKey || '').trim();
    if (!apiKey) throw new Error('Gemini API anahtarı boş.');
    const model = aiConfig.geminiModel || 'gemini-2.5-flash';
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: [{ role: 'user', parts: [{ text: user }] }],
        generationConfig: { temperature: 0.3 },
      }),
    });
    if (!res.ok) {
      const errTxt = await res.text().catch(() => '');
      throw new Error(`Gemini hatası (${res.status}): ${errTxt.slice(0, 180)}`);
    }
    const data = await res.json();
    const out = data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('').trim();
    if (!out) throw new Error('Gemini boş yanıt döndürdü.');
    return { text: out, provider: `Gemini (${model})` };
  }

  throw new Error(`Desteklenmeyen AI sağlayıcı: ${provider}`);
}

export async function defineWordSmart(aiConfig, { word, context }) {
  // 1) If AI is configured, get rich contextual meaning first
  if (aiConfig?.provider && aiConfig.provider !== 'off') {
    try {
      const aiRes = await runAiTask(aiConfig, { task: 'define', text: word, context });
      return {
        word,
        meaning: aiRes.text,
        phonetic: '',
        source: aiRes.provider,
      };
    } catch {
      // Fall back to API-less open dictionary if local/cloud AI is unreachable
    }
  }
  // 2) API-less open dictionary (TDK / Free Dictionary / Wiktionary)
  const dictRes = await lookupOpenDictionary(word);
  if (dictRes) return dictRes;

  return {
    word,
    meaning: '',
    phonetic: '',
    source: 'manual',
  };
}
