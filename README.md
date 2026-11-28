# Pixel Pond

لعبة ديسكتوب بكسل آرت: بِركة سمك كوي، ووضع تاني بقطط في أوضة.

- **سمك:** السمك يهرب من الماوس، والدوسة ترمي أكل.
- **قطط:** الماوس ليزر والقطط تجري وراه، والدوسة ترمي أكل.
- `1` / `2` للتبديل بين الوضعين، `F11` ملء الشاشة.

## التحميل

آخر نسخة من صفحة [Releases](https://github.com/MustafaAswany/pixel-pond/releases/latest) — نزّل `PixelPond-Setup-x.y.z.exe`.
البرنامج بيتشيّك على التحديثات لوحده كل ما يتفتح، والإزالة من Control Panel ← Programs.

## إصدار تحديث

1. غيّر `version` في `package.json` (مثلاً `1.0.1`).
2. `git commit -am "v1.0.1" && git tag v1.0.1 && git push --follow-tags`

GitHub Actions بيبني ملف التثبيت وينشره في Releases تلقائيًا.

## التشغيل للتطوير

```
npm install
npm start
```
