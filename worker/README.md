# kelime-tts — ses aracısı

Kelime Yörüngesi'nin seslendirmesi bu Worker üzerinden yapılır. Gemini API anahtarı
yalnızca burada, Cloudflare secret'ında durur; tarayıcıya hiç gönderilmez.

## Ne yapar

- `POST /tts` — `{ text, passage, voice }` alır, Google Gemini TTS'e gider, sesi base64 döner.
  Birincil yol Interactions API (`gemini-3.8-flash-lite-tts`), yedek yol `generateContent`
  (`gemini-2.5-flash-preview-tts`).
- `POST /define` — `{ word, sentence }` alır, sözlükte olmayan kelimenin Türkçe karşılığını
  `{ pos, tr }` olarak döner. Metin modeli `gemini-3.5-flash-lite`; sonuç KV'de `def:<kelime>`
  anahtarında 180 gün saklanır, aynı kelime tekrar sorulmaz.
- `GET /health` — anahtar tanımlı mı, günlük kota ne kadar.

Koruma: yalnızca izinli kaynaklar (`https://kelime.diltura.com` + yerel geliştirme),
900 karakter metin sınırı, ses adı listesi, IP başına günde 80 üretim, site geneli 1500.
Sözlük için IP başına günde 600, site geneli 6000 sorgu; önbellekte olan kelime kotadan düşmez.
Ziyaretçi tarayıcısı da `localStorage` içinde (`ky.def.v1`) kendi önbelleğini tutar.

## Kurulum

```powershell
cd worker
npm install
npx wrangler login
npx wrangler kv namespace create RATE      # çıkan id'yi wrangler.toml'a yaz, yorumu aç
npx wrangler secret put GEMINI_KEY         # api-key.txt içeriğini yapıştır
npm run deploy
```

Deploy sonrası `https://tts.diltura.com/health` → `{"ok":true,...}` dönmelidir.

## Yerel geliştirme

```powershell
Copy-Item .dev.vars.example .dev.vars      # sonra içine gerçek anahtarı yaz
npm run dev                                # http://127.0.0.1:8787
```

Site `localhost`/`127.0.0.1` üzerinden açıldığında `speech.js` ve `define.js` otomatik olarak
`http://127.0.0.1:8787/...` adresini kullanır; canlıda `https://tts.diltura.com/...`.

## Anahtar sızarsa

Cloudflare panelinden `GEMINI_KEY` secret'ını güncelle, Google AI Studio'dan eski anahtarı
iptal et. Depoda anahtar yok; `api-key.txt` yerelde kalır.
