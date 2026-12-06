import { getLanguage } from './i18n.js';

const strings = {
  ja: ['画像を保存して投稿', '結果画像を保存', 'Xの投稿画面を開く', '結果画像を準備中です。', '保存した画像をXで添付できます。', '結果画像を作れませんでした。本文は共有できます。'],
  en: ['Save the image and post', 'Save result image', 'Open X composer', 'Preparing result image…', 'Attach the saved image in X.', 'Image unavailable. You can still share the text.'],
  de: ['Bild speichern und posten', 'Ergebnisbild speichern', 'X-Editor öffnen', 'Bild wird vorbereitet…', 'Das gespeicherte Bild in X anhängen.', 'Bild nicht verfügbar. Text kann geteilt werden.'],
  es: ['Guardar imagen y publicar', 'Guardar imagen del resultado', 'Abrir editor de X', 'Preparando la imagen…', 'Adjunta la imagen guardada en X.', 'Imagen no disponible. Puedes compartir el texto.'],
  fr: ['Enregistrer l’image et publier', 'Enregistrer l’image du résultat', 'Ouvrir l’éditeur de X', 'Préparation de l’image…', 'Joignez l’image enregistrée dans X.', 'Image indisponible. Le texte peut être partagé.'],
  id: ['Simpan gambar dan bagikan', 'Simpan gambar hasil', 'Buka editor X', 'Menyiapkan gambar…', 'Lampirkan gambar yang disimpan di X.', 'Gambar tidak tersedia. Teks masih bisa dibagikan.'],
  it: ['Salva l’immagine e pubblica', 'Salva immagine del risultato', 'Apri l’editor di X', 'Preparazione immagine…', 'Allega l’immagine salvata in X.', 'Immagine non disponibile. Puoi condividere il testo.'],
  ko: ['이미지 저장 및 게시', '결과 이미지 저장', 'X 작성 화면 열기', '결과 이미지 준비 중…', '저장한 이미지를 X에 첨부하세요.', '이미지를 만들 수 없지만 텍스트는 공유할 수 있습니다.'],
  'pt-BR': ['Salvar imagem e publicar', 'Salvar imagem do resultado', 'Abrir editor do X', 'Preparando a imagem…', 'Anexe a imagem salva no X.', 'Imagem indisponível. Ainda é possível compartilhar o texto.'],
  ru: ['Сохранить изображение и опубликовать', 'Сохранить изображение результата', 'Открыть редактор X', 'Создаём изображение…', 'Прикрепите сохранённое изображение в X.', 'Изображение недоступно. Текст можно отправить.'],
  th: ['บันทึกภาพและโพสต์', 'บันทึกภาพผลลัพธ์', 'เปิดหน้าสร้างโพสต์ X', 'กำลังเตรียมภาพผลลัพธ์…', 'แนบภาพที่บันทึกไว้บน X', 'สร้างภาพไม่ได้ แต่ยังแชร์ข้อความได้'],
  tr: ['Görseli kaydet ve gönder', 'Sonuç görselini kaydet', 'X oluşturucusunu aç', 'Görsel hazırlanıyor…', 'Kaydettiğiniz görseli X’e ekleyin.', 'Görsel yok. Metni paylaşabilirsiniz.'],
  vi: ['Lưu ảnh và đăng', 'Lưu ảnh kết quả', 'Mở trình soạn X', 'Đang chuẩn bị ảnh…', 'Đính kèm ảnh đã lưu trên X.', 'Không có ảnh. Bạn vẫn có thể chia sẻ văn bản.'],
  'zh-Hans': ['保存图片并发帖', '保存结果图片', '打开 X 发帖页', '正在准备结果图片…', '可在 X 中附上已保存的图片。', '无法生成图片，仍可分享文字。'],
  'zh-Hant': ['儲存圖片並發文', '儲存結果圖片', '開啟 X 發文頁', '正在準備結果圖片…', '可在 X 中附上已儲存的圖片。', '無法產生圖片，仍可分享文字。']
};
const box = document.querySelector('#result-image-actions');
const download = document.querySelector('#result-image-save');
const intent = document.querySelector('#result-image-intent');
const feedback = document.querySelector('#result-image-state');
let version = 0;
let key = null;
let blobUrl = null;
let file = null;
let failed = false;

export function clearResultImage() {
  if (key === null) return;
  ++version;
  if (blobUrl) URL.revokeObjectURL(blobUrl);
  key = blobUrl = file = null;
  failed = false;
  box.hidden = true;
  box.open = false;
  download.hidden = true;
  download.removeAttribute('href');
  intent.removeAttribute('href');
  feedback.textContent = '';
}

function paint({title, mode, result, scoreLabel, score, record, best, cleared, warning, language}) {
  const output = document.createElement('canvas');
  output.width = 960;
  const ctx = output.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');
  const segment = type => typeof Intl.Segmenter === 'function'
    ? new Intl.Segmenter(language, {granularity: type}) : null;
  const graphemes = segment('grapheme'), words = segment('word');
  const cut = (text, seg) => seg ? [...seg.segment(text)].map(p => p.segment) : Array.from(text);
  const labels = [], cards = [];
  const family = 'system-ui, -apple-system, "Noto Sans CJK JP", sans-serif';
  const gold = '#f5c451', paper = '#f2eee4', muted = '#c3bbab';
  let cursor = 123;
  function add(text, size, weight, ink, max = 680, spacing = 0) {
    if (!text) return;
    const font = `${weight} ${size}px ${family}`;
    ctx.font = font;
    const tokens = (words ? cut(text, words) : text.split(/(\s+)/u))
      .flatMap(part => ctx.measureText(part).width > max ? cut(part, graphemes) : [part]);
    let line = '';
    const push = text => {
      if (!text.trim()) return;
      labels.push([text.trimEnd(), cursor, font, ink]);
      cursor += Math.ceil(size * 1.29);
    };
    for (const token of tokens) {
      if (line && ctx.measureText(line + token).width > max) {
        push(line); line = token.trimStart();
      } else line += line ? token : token.trimStart();
    }
    push(line);
    cursor += spacing;
  }

  add(title, 52, 900, paper, 680, 12);
  add(mode, 27, 850, gold, 720, 11);
  add(result, 36, 900, paper, 680, 25);
  function panel(fill, stroke, render) {
    const top = cursor; cursor += 21;
    render();
    cursor += 16;
    cards.push({top, height: cursor - top, fill, stroke});
    cursor += 18;
  }
  panel('rgba(245,196,81,.09)', 'rgba(245,196,81,.44)', () => {
    add(scoreLabel, 30, 780, muted, 680, 3);
    ctx.font = `900 88px ${family}`;
    const scoreSize = Math.max(52, Math.min(88, Math.floor(88 * 650 / Math.max(ctx.measureText(score).width, 1))));
    add(score, scoreSize, 900, gold);
  });
  if (record || best) panel('rgba(255,255,255,.05)', 'rgba(255,255,255,.18)', () => {
    add(record, 35, 850, '#fff0bf', 680, 3);
    add(best, 30, 750, paper);
  });
  if (warning) add(warning, 27, 750, '#ffb0a4', 700, 18);
  if (cleared) panel('rgba(255,255,255,.04)', 'rgba(255,255,255,.18)', () => {
    add(cleared, 34, 800, paper);
  });

  output.height = cursor + 48;
  const box = (x,y,w,h,r,fill,stroke) => {
    ctx.beginPath();ctx.roundRect(x,y,w,h,r);ctx.fillStyle=fill;ctx.fill();
    if (stroke) {ctx.strokeStyle=stroke;ctx.lineWidth=2;ctx.stroke();}
  };
  const bg = ctx.createLinearGradient(0, 0, 0, output.height);
  bg.addColorStop(0, '#10141d'); bg.addColorStop(1, '#090b10');
  ctx.fillStyle=bg;ctx.fillRect(0,0,960,output.height);
  const glow = ctx.createRadialGradient(480,290,20,480,290,525);
  glow.addColorStop(0, 'rgba(245,196,81,.15)');glow.addColorStop(1, 'rgba(245,196,81,0)');
  box(38,32,884,output.height-64,34,glow,'rgba(245,196,81,.17)');
  for (const {top,height,fill,stroke} of cards) box(100,top,760,height,23,fill,stroke);
  const pips = [[[17,17]],[[9,9],[25,25]],[[9,9],[17,17],[25,25]]];
  for (let i=0;i<3;i++) {
    const x=421+i*42,y=68;
    box(x,y,34,34,7,i===1?'#f5c451':'#20242d','#b5995e');
    ctx.fillStyle=i===1?'#17130a':'#f5c451';
    for (const [dx,dy] of pips[i]) {ctx.beginPath();ctx.arc(x+dx,y+dy,2.8,0,2*Math.PI);ctx.fill();}
  }
  ctx.textBaseline = 'top';
  ctx.textAlign = 'center';
  for (const [text, y, font, ink] of labels) {
    ctx.font = font; ctx.fillStyle = ink; ctx.fillText(text, 480, y);
  }
  return output;
}

export function prepareResultImage(data, content) {
  const language = getLanguage();
  const nextKey = JSON.stringify([language, data, content.text]);
  if (nextKey === key) return;
  clearResultImage();
  key = nextKey;
  const token = version;
  const words = strings[language] ?? strings.en;
  box.querySelector('summary').textContent = words[0];
  download.textContent = words[1];
  intent.textContent = words[2];
  intent.href = 'https://x.com/intent/post?' + new URLSearchParams({text: content.text});
  feedback.textContent = words[3];
  box.hidden = false;
  const fail = () => {
    if (token !== version) return;
    failed = true;
    feedback.textContent = words[5];
  };
  const render = () => {
    if (token !== version) return;
    try {
      paint({...data, language}).toBlob(blob => {
        if (token !== version) return;
        if (!blob) return fail();
        try {
          file = typeof File === 'function' ? new File([blob], 'sainome-result.png', {type: 'image/png'}) : null;
          blobUrl = URL.createObjectURL(blob);
          download.href = blobUrl;
          download.hidden = false;
          feedback.textContent = words[4];
        } catch {
          fail();
        }
      }, 'image/png');
    } catch {
      fail();
    }
  };
  if (document.fonts?.status === 'loading') document.fonts.ready.then(render, render);
  else render();
}

export async function shareResultImage(content, openText) {
  const token = version;
  if (!blobUrl) {
    box.open = true;
    return failed ? openText(content) : 'preparing';
  }
  const payload = {files: [file], text: content.text.split('\n').filter(line => line !== content.url).join('\n'), url: content.url};
  let nativeWorks = false;
  try {
    nativeWorks = !!file && typeof navigator.share === 'function'
      && navigator.canShare?.({files: payload.files}) === true && navigator.canShare(payload) === true;
  } catch { /* keep PNG download */ }
  if (!nativeWorks) {
    box.open = true;
    download.click();
    return openText(content);
  }
  try {
    // There is no async work before share; retain the click's activation.
    await navigator.share(payload);
    return 'shared';
  } catch (error) {
    if (error?.name === 'AbortError') return 'cancelled';
    if (token === version) box.open = true;
    return 'manual';
  }
}
