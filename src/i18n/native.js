"use strict";

// English, simplified Chinese, traditional Chinese, Japanese, Korean, German, French, Spanish.
const labels = [
  ["current","当前模型","目前模型","現在のモデル","현재 모델","Aktuelles Modell","modèle actif","modelo actual"],
  ["The saved model is unavailable. Using the CLI selection ({0}).","保存的模型不在可选列表中，沿用 CLI 当前模型（{0}）。","儲存的模型不在清單中，沿用 CLI 目前的模型（{0}）。","保存したモデルを利用できないため、CLI の選択（{0}）を使います。","저장된 모델을 사용할 수 없어 CLI의 현재 모델({0})을 사용합니다.","Das gespeicherte Modell ist nicht verfügbar. Die CLI-Auswahl ({0}) bleibt aktiv.","Le modèle enregistré est indisponible. Le modèle actuel du CLI ({0}) reste actif.","El modelo guardado no está disponible. Se usará el actual de la CLI ({0})."],
  ["This CLI cannot resume the current ACP session.","该 CLI 无法续接当前 ACP 会话。","此 CLI 無法接續目前的 ACP 工作階段。","この CLI では現在の ACP セッションを再開できません。","이 CLI는 현재 ACP 세션을 재개할 수 없습니다.","Diese CLI kann die aktuelle ACP-Sitzung nicht fortsetzen.","Cette CLI ne peut pas reprendre la session ACP en cours.","Esta CLI no puede reanudar la sesión ACP actual."],
  ["This ACP agent cannot accept images.","该 ACP 通道不支持图片。","此 ACP 通道不支援圖片。","この ACP は画像入力に対応していません。","이 ACP는 이미지 입력을 지원하지 않습니다.","Dieser ACP-Agent unterstützt keine Bilder.","Cet agent ACP ne prend pas en charge les images.","Este agente ACP no acepta imágenes."],
  ["This ACP agent cannot accept audio.","该 ACP 通道不支持音频。","此 ACP 通道不支援音訊。","この ACP は音声入力に対応していません。","이 ACP는 오디오 입력을 지원하지 않습니다.","Dieser ACP-Agent unterstützt keine Audiodaten.","Cet agent ACP ne prend pas en charge l’audio.","Este agente ACP no acepta audio."],
  ["Invalid or oversized audio segment.","音频片段格式不受支持或过大。","音訊片段格式不受支援或過大。","音声の形式またはサイズに問題があります。","오디오 형식이 잘못되었거나 용량이 너무 큽니다.","Ungültiger oder zu großer Audioabschnitt.","Extrait audio non valide ou trop volumineux.","Fragmento de audio no válido o demasiado grande."],
  ["Local tool","本机工具","本機工具","ローカルツール","로컬 도구","Lokales Werkzeug","Outil local","Herramienta local"],
];

function nativeLabels(lang) {
  const n = ["zh-Hant","ja","ko","de","fr","es"].indexOf(lang) + 2;
  return Object.fromEntries(labels.map(row => [row[n === 2 ? 1 : 0],row[n]]));
}

module.exports = { nativeLabels };
