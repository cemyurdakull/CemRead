# CemRead — ReadLikeCem

**[English](#english) · [Türkçe](#türkçe)**

---

<a id="english"></a>
## English

An open-source, cross-platform (**Windows, Linux, Docker / Web**) PDF, EPUB & Markdown (`.md`) reader built for deep reading and research — featuring single-key multi-color highlighting & underlining, pinnable margin notes placed cleanly outside the text, custom PDF paper tinting with automatic WCAG ink contrast protection, offline OCR, Fill & Sign, vocabulary glossary, and **100% embedded annotations** (zero sidecar files).

### Key Features

- **Single-Key Highlight & Underline:** Select text and press a single customizable key (`Q/W/E/R`, `A/S/D/F`, `X`) to highlight, underline, or strike through instantly.
- **Smart Pinnable Margin Notes:** Bubble notes dock cleanly into the page's outer margin with thin leader lines—never covering your text. Pin important notes (`📌`), collapse others, drag freely, or toggle visibility (`Pinned / All / Hidden`) with `H`.
- **PDF + EPUB + Markdown (`.md`) with 100% Embedded Storage:**
  - Saves standard ISO PDF annotations (`/Highlight`, `/Underline`, `/StrikeOut`, `/Text` + `/AP`) directly inside the `.pdf` so they open in any PDF viewer.
  - Embeds EPUB annotations inside `META-INF/cemread-annotations.json` and Markdown annotations inside a hidden trailing HTML comment (`<!-- cemread-annotations ... -->` — invisible in GitHub, Obsidian, and VS Code), with one-click export to annotated PDF (`Ctrl+Shift+S`).
- **Automatic Offline OCR for Scanned PDFs + Region Drawing:** Automatically runs local offline OCR (Turkish + English) on image-only PDF pages for word-by-word selection, highlighting, search (`Ctrl+F`), and lookup; supports free-form region annotations (`Alt + Drag`).
- **Single-Page & 2-Page Book Spread View:** Switch between single-page and side-by-side 2-page spread with margin notes automatically docking to the left/right outer margins.
- **Fill & Sign + AcroForm Support:** Add text (`T`), checkmarks (`✓`), crosses (`✗`), and transparent drawn/PNG signatures (`✒`) to flat PDFs, fill interactive AcroForm fields, and optionally **Flatten & Save** permanently.
- **Vocabulary Glossary (*Lügat*) & Optional Local/Cloud AI:** Press `K` on any word for dotted underline + hover definition via free open dictionaries (TDK / Free Dictionary / Wiktionary) with Anki (`.tsv`) & Markdown export. Optionally connect **local Ollama**, **LM Studio**, OpenRouter, Groq, OpenAI, or Google Gemini for inline translation and commentary (off by default).
- **Eye-Friendly Themes, WCAG Paper/Ink Contrast, Session Font & 3-Level Text Sharpness:** 5 reading themes (Sepia, Sage, Night, Amber Night, Light), custom PDF paper color picker with automatic WCAG `>= 4.5:1` contrast protection, session-only font switcher, and 3-level **Text Sharpness (`Soft | Crisp 2x | Sharp HD`)** inside the Paper popover.
- **Toner-Friendly Printing (`Ctrl+P`):** Print with embedded highlights, filled forms, and signatures — or print the clean original document — with custom page ranges and automatic pure-white paper protection even in Dark Mode.

### Quick Start

```bash
# 1. Docker (Web UI at http://localhost:3847)
docker compose up -d --build

# 2. Desktop App (Windows / Linux)
git clone https://github.com/cemyurdakull/CemRead.git
cd CemRead
npm install
npm start

# 3. Web Mode (Node.js without Docker)
npm run web
```

Build installers: `npm run dist` (Windows NSIS & Portable) or `npm run dist:linux` (AppImage & `.deb`).

### License

Licensed under [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE) (compatible with `MuPDF`).

---

<a id="türkçe"></a>
## Türkçe

Göz yormayan, tek harfle çok renkli alt çizgi/boyama yapan, sabitlenebilir ve boş kenarlara yerleştirilebilen baloncuk notlarına, özel PDF kağıt rengine ve otomatik WCAG yazı kontrastına sahip, **tüm çalışmayı doğrudan dosyanın içine gömen** açık kaynaklı, çapraz platform (Windows, Linux, Docker) PDF, EPUB & Markdown (`.md`) okuyucu.

### Öne Çıkan Özellikler

- **Tek Harfle Çok Renkli Alt Çizgi & Boyama (Highlight):** Metni seçip tek bir harfe basarak anında farklı renklerde altını çizebilir veya boyayabilirsin.
- **Akıllı & Sabitlenebilir Kenar Notları:**
  - Notlar okunan metni kapatmadan sayfanın **boş kenar boşluğunda baloncuk** olarak açılır ve ince bağlantı çizgisiyle ilgili satıra bağlanır.
  - **📌 Sabitle** butonuyla istediğin notları hep açık bırakabilir, diğerlerini kenarda ufak bir simgeye küçültebilirsin.
  - Üst çubuktan tek tıkla (veya `H` tuşuyla) **Sabit / Tümü / Gizle** arasında geçiş yapabilirsin.
  - Baloncuklar üst üste binmeden otomatik hizalanır; başlığından tutup istediğin boş alana sürükleyebilirsin.
- **PDF + EPUB + Markdown (`.md`) Desteği (Tamamen Gömülü Kayıt):**
  - **PDF**, **EPUB** ve **Markdown (`.md` / `.markdown`)** belgelerini aynı hız ve konforla açar; Markdown başlıklarından otomatik İçindekiler ağacı üretir, tabloları, kod bloklarını, alıntıları ve yerel görselleri kitap tipografisiyle sayfalar.
  - Ayrı yan dosya oluşturmaz. PDF'lerde standart ISO PDF açıklamaları (`/Highlight`, `/Underline`, `/StrikeOut`, `/Text` + `/AP`), EPUB'larda `.epub` arşivinin içine (`META-INF/cemread-annotations.json`), Markdown'da ise GitHub/Obsidian/VS Code'da görünmeyen gizli yorum bloğuna (`<!-- cemread-annotations ... -->`) gömerek kaydeder; `Ctrl+Shift+S` ile notlu EPUB veya Markdown'ı standart gömülü PDF olarak da dışa aktarabilirsin.
- **Taranmış / Resim PDF'lerde Otomatik Kelime Kelime OCR + Bölge Çizimi:**
  - Metin katmanı olmayan taranmış (resim) PDF sayfalarında **%100 çevrimdışı (offline) Türkçe + İngilizce OCR** otomatik devreye girer (~0.8 sn) ve **kelime kelime seçme, boyama, alt çizme, kopyalama, arama (`Ctrl+F`), Okuma Modu ve Lügat/Çeviri** imkânı sunar.
  - Ayrıca üst çubuktaki **Bölge** modu veya **`Alt + Sürükle`** ile şekil/tablo/resim üzerine serbest dikdörtgen çizim de yapabilirsin.
- **Tek Sayfa & Çift Sayfa (1 Karede 2 Sayfa) Görünümü:**
  - Üst çubuktaki **Tek | Çift** anahtarıyla kitap gibi yan yana 2 sayfa okuyabilirsin; sol sayfanın kenar notları sol dış boşluğa, sağ sayfanın notları sağ dış boşluğa otomatik yerleşir.
- **PDF Form Doldur & İmzala (Fill & Sign + AcroForm):**
  - Üst çubuktaki **Doldur** düğmesiyle etkileşimsiz düz PDF'lerde istediğin yere **Türkçe metin (`T`)**, **tik (`✓`)**, **çarpı (`✗`)** ve fareyle çizilmiş ya da PNG yüklenmiş **şeffaf imza (`✒`)** koyabilirsin.
  - Etkileşimli **AcroForm** (metin kutusu, onay kutusu, açılır liste) içeren PDF formlarını doğrudan doldurup kaydedebilir, dilersen **🔒 Düzleştir & Kaydet** ile kalıcı olarak kilitleyebilirsin.
- **Lügat (Kelime Defteri) + Opsiyonel Yerel/Bulut AI Asistan:**
  - Bilmediğin bir kelimeyi seçip `K` tuşuna basınca altında zarif **noktalı alt çizgi** oluşur; fareyle üzerine gelince (**hover**) anlam kartı çıkar.
  - AI kapalıyken bile **API'siz açık sözlüklerden (TDK / Free Dictionary / Vikisözlük)** otomatik anlam çeker; hem **Bu Kitap** hem de tüm kitaplarını birleştiren **Külliyat (`vocabulary.json`)** havuzunda toplar ve **Anki (`.tsv`) / Markdown** olarak dışa aktarır.
  - İstersen **Ayarlar → AI & Sözlük** altından **Yerel Ollama (API'siz, %100 offline)**, **LM Studio / llama.cpp**, **OpenRouter / Groq / OpenAI** veya **Google Gemini** bağlayarak seçili pasajları tek tıkla kenar baloncuğu olarak çevirip yorumlatabilirsin. Varsayılan olarak kapalıdır ve arayüzde kalabalık yapmaz.
- **Göz Dostu Temalar, Özel PDF Kağıt Rengi, Oturum Fontu & 3 Kademeli Yazı Netliği:**
  - 5 okuma teması: **Sıcak Kağıt (Sepya)**, **Adaçayı**, **Gece Modu**, **Amber Gece**, **Aydınlık** + Parlaklık/Kontrast ayarı.
  - Üst çubuktaki **Kağıt** menüsü içinden: özel kağıt/yazı rengi (**WCAG `>= 4.5:1` otomatik kontrast korumalı**), **oturuma özel font & boyut seçimi** ve **Yazı Netliği (`Yumuşak | Net | Keskin HD`)** ayarını tek tıkla değiştirebilirsin.
- **Toner Dostu Yazdırma (`Ctrl+P`):**
  - İster çizimler, doldurulan formlar ve imzalarla ister temiz ham belge olarak; tüm sayfalar, geçerli sayfa veya özel sayfa aralığı (`1-3, 5`) seçerek çıktı alabilirsin. Ekranda Gece Modu veya renkli kağıt açık olsa bile yazıcıya otomatik **saf beyaz arka plan** gönderilir.
- **Özelleştirilebilir `config.json` + Uygulama İçi Ayarlar:**
  - Hem uygulama içi **Ayarlar (⚙)** penceresinden hem de `config.json` dosyasından istediğin harfi istediğin renk ve işleme atayabilirsin.

### Kurulum & Çalıştırma

#### 1. Docker ile Çalıştırma (Linux / macOS / Windows / Sunucu)

```bash
docker compose up -d --build
```

Tarayıcıda aç: **http://localhost:3847**

- PDF dosyalarını `./data` klasörüne koyabilir veya arayüzden doğrudan sürükleyip bırakabilirsin.
- `Ctrl+S` yaptığında değişiklikler doğrudan `/data` içindeki `.pdf` dosyasına gömülerek kaydedilir; **Farklı Kaydet (`Ctrl+Shift+S`)** gömülü PDF'i bilgisayarına indirir.
- `config.json` ayarların `./data/config.json` içinde kalıcı olarak saklanır.

Tek komutla Docker:
```bash
docker build -t cemread .
docker run -d -p 3847:3847 -v "$(pwd)/data:/data" --name cemread cemread
```

#### 2. Linux Masaüstü Uygulaması (Native)

```bash
git clone https://github.com/cemyurdakull/CemRead.git
cd CemRead
npm install
npm start
```

Linux kurulum paketleri (`.AppImage` ve `.deb`) üretmek için:
```bash
npm run dist:linux
```

#### 3. Windows Masaüstü Uygulaması (Kurulum & Portable)

```powershell
npm install
npm start
```

Windows kurulum (`CemRead Setup 1.0.0.exe`) ve taşınabilir (`CemRead-Portable-1.0.0.exe`) paket üretmek için:
```powershell
npm run dist
```

#### 4. Web Modu (Docker olmadan, doğrudan Node.js ile)

```bash
npm run web
# http://localhost:3847 adresinde açılır
```

### Varsayılan Tek Harf Kısayolları

| Tuş | İşlem | Renk |
| --- | --- | --- |
| `Q` | Boyama (Highlight) | Sarı |
| `W` | Boyama (Highlight) | Yeşil |
| `E` | Boyama (Highlight) | Mavi |
| `R` | Boyama (Highlight) | Mercan |
| `A` | Alt Çizgi | Kırmızı |
| `S` | Alt Çizgi | Mavi |
| `D` | Alt Çizgi | Yeşil |
| `F` | Alt Çizgi | Mor |
| `X` | Üstü Çizili | Koyu Turuncu |
| `N` | Kenar Notu (Seçili metne veya boşluğa) | Amber |
| `K` | Kelime / Lügat | Turkuaz |
| `H` | Kenar notu görünürlüğünü değiştir (Sabit / Tümü / Gizle) | — |

Diğer kısayollar: `Ctrl+O` (Aç), `Ctrl+S` (PDF'e Gömerek Kaydet), `Ctrl+Shift+S` (Farklı Kaydet), `Ctrl+P` (Yazdır), `Ctrl+Z` / `Ctrl+Y` (Geri Al / Yinele), `Ctrl+F` (Ara), `Ctrl + Tekerlek` (Yakınlaştır).

### Test

```bash
npm test
```

### Lisans

Bu proje [GNU Affero General Public License v3.0 (AGPL-3.0)](LICENSE) ile açık kaynak olarak lisanslanmıştır (`MuPDF` bağımlılığı ile tam lisans uyumludur).
