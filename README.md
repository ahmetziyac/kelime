# Kelime Yörüngesi

*4000 Essential English Words 6* kitabının 30 ünitesini (600 kelime) gezegen biçiminde bir 3B sahnede çalıştıran tek sayfalık web uygulaması.
Canlı: <https://kelime.diltura.com/>

## Ne var

- **Kartlar** — üç boyutlu yörüngede dönen 30 ünite; karta tıkla, çevir, telaffuzu dinle.
- **Okuma** — kitabın 30 metni; hedef kelimeler vurgulu, kelimeye tıkla-anlamı gör, cümle cümle dinle.
- **Ders** — her ünite için 12 bölümlük Türkçe ders (tanıtım, paragraf çevirisi, kelime analizi, dil bilgisi odağı…). Bölümler sunucuda önceden üretilir ve önbelleğe alınır.
- **Arayüz** — neo-brutalist tasarım: kalın çerçeve, sert gölge, sıfır yuvarlak köşe, sarı/pembe/mavi vurgular. Tema listesinden diğer paletlere geçilebilir.
- **Açılış** — `intro.html`: yedi iç içe dünyada sonsuz zoom yapan three.js sahnesi; altında Konya silueti. Sahne kurulamazsa brutalist perde devreye girer ve 18 saniye sonra uygulamaya geçilir.

## Yerel çalıştırma

```bash
python -m http.server 8123 --bind 127.0.0.1
```

Ses, sözlük ve ders uçları Cloudflare Worker'da (`worker/`). Yerelde denemek için:

```bash
cd worker
npx wrangler dev --ip 127.0.0.1 --port 8787 --local
```

`app.js` içindeki `API` adresini geçici olarak `http://127.0.0.1:8787` yapmayı unutma.

## Yayın

- Statik dosyalar GitHub Pages üzerinden yayınlanır (`main` dalı).
- Worker: `cd worker && npx wrangler deploy` → `tts.diltura.com`.
- **Önbellek**: `styles.css?v=`, `app.js?v=` ve `app.js` içindeki `scene.js?v=` / `audio.js?v=` / `speech.js?v=` sürümlerini her değişiklikte artır; Pages önbelleği ~10 dakika yaşar.
- Maliyet notları: [`worker/README.md`](worker/README.md).

## Kaynaklar

- Açılış sahnesi: [Ouroboros — RezAIT00/agent-demos](https://github.com/RezAIT00/agent-demos/tree/main/prompts/ouroboros/generations/sonnet-5.6-next-new-checkpoint) (three.js 0.170.0).
- Yazı tipleri: Sora, Manrope (SIL Open Font License).
