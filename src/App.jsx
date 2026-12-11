import {beginApiWork,cancelApiWork,isCurrentApiWork,isApiWorkCancelled} from './lib/api-work.js';
import { OPENAI_TEXT_MODELS, OPENAI_TEXT_PRICE_SNAPSHOT_DATE, DEFAULT_OPENAI_TEXT_MODEL, setOpenAITextModel, getOpenAITextModelStatus } from './lib/openai';
// AIキャラクターシートメーカー V1.0 — メインアプリ
// 完全独立アプリ。他アプリとは混ぜない。
import React, { useState, useMemo, useCallback, useRef, useEffect } from 'react';
import './App.css';
import { connectFuruMcp, mcpAppError } from './mcp-connection.js';
import { OPTIONS, DEFAULT_FORM_DATA, BACKUP_DATA, SECTIONS, PRESETS, THEME_PRESETS } from './lib/options';
import { buildPrompt } from './lib/prompt';
import { ART_STYLE_SETTINGS, chooseArtStyle, resolveArtStyleProfile } from './lib/art-style';
import { FACE_PARTS, FACE_PRESETS, applyFacePreset, randomFace } from './lib/face-design';
import { composeCharacterSheet } from './lib/character-sheet-renderer';
import { generateFieldValueAI, generateGachaTextsAI, generateImageAI, inferPromptFromImageAI, setActiveEngine, getEngineDisplayName, setApiKeys, getActiveEngine } from './lib/ai-provider';
import { applyRandomProfileText } from './lib/profile-randomizer';
import { applyThemePreset, lockCharacterIdentity, releaseCharacterIdentity } from './lib/preset-actions';
import { createPromptDownloadUrl, createPromptFileName } from './lib/prompt-download';
import { downloadCharacterImage } from './lib/image-download';
import {
  createCharacterSheetMetadata,
  embedCharacterSheetMetadata,
  importCharacterSheetImage,
} from './lib/png-character-sheet-metadata';
import FieldInput from './components/FieldInput';

const SYSTEM_VERSION = "1.6.6";
const APP_NAME = "AIキャラクターシートメーカー";

function ManualLinks() {
  return (
    <nav className="manual-links" aria-label="PDFマニュアル">
      <a href="./downloads/character-sheet-maker-manual.pdf" target="_blank" rel="noopener noreferrer">📖 操作マニュアル PDF（別タブ）</a>
      <a href="./downloads/character-sheet-maker-api-guide.pdf" target="_blank" rel="noopener noreferrer">🔑 API設定ガイド PDF（別タブ）</a>
      <span>人物設計・シート保存の操作とAPIの準備を確認できます。</span>
    </nav>
  );
}

function RelatedApps() {
  return (
    <nav className="related-apps" aria-label="関連アプリ">
      <a className="related-app-link" href="https://furuyan1234.github.io/story-maker/" target="_blank" rel="noopener noreferrer">
        <span className="related-app-heading">Story Maker <small>別タブ ↗</small></span>
        <span className="related-app-description">保存したシートを「登場人物」へ読み込み、物語や漫画シナリオを作ります。</span>
      </a>
      <a className="related-app-link" href="https://furuyan1234.github.io/nano-banana-pro/" target="_blank" rel="noopener noreferrer">
        <span className="related-app-heading">Super FURU AI 4-koma System <small>別タブ ↗</small></span>
        <span className="related-app-description">保存したキャラクターシートをSTEP1へ読み込み、漫画を作ります。</span>
      </a>
    </nav>
  );
}


// === スマート連携テーブル ===
// 幼児系 → 体型制限
const CHILD_AGES = ['乳幼児（1〜3歳）', '幼児（4〜6歳）', '児童（7〜12歳）'];
const CHILD_BUILDS = ['標準的・バランス重視', '華奢・小柄', '細身（ガリガリ）'];
// 世界観 → 衣装の適合マップ
const ERA_COSTUME_MAP = {
  '現代・都市裏社会': ['ストリート・カジュアル', '特殊戦闘服', 'フォーマルスーツ', '高級モード'],
  '現代・日常・学園': ['ストリート・カジュアル', '学生服', 'ジャージ', 'フォーマルスーツ', 'メイド・執事服'],
  '近未来・サイバーパンク': ['サイバーウェア', '特殊戦闘服', 'ストリート・カジュアル', '近代軍服'],
  '中世ファンタジー': ['西洋鎧', '魔道士ローブ', '伝統和装', '忍者装束', 'ストリート・カジュアル'],
  '和風伝奇・戦国': ['伝統和装', '忍者装束', '西洋鎧'],
  '19世紀スチームパンク': ['フォーマルスーツ', '高級モード', '近代軍服', '特殊戦闘服'],
  '宇宙時代・SF': ['サイバーウェア', '特殊戦闘服', '近代軍服'],
  '終末世界': ['ストリート・カジュアル', '特殊戦闘服', 'ジャージ'],
  '昭和レトロ': ['ストリート・カジュアル', '学生服', 'ジャージ', 'フォーマルスーツ'],
  '古代神話': ['魔道士ローブ', '伝統和装', '西洋鎧'],
  '異世界': ['魔道士ローブ', '西洋鎧', '伝統和装', '忍者装束', 'メイド・執事服', 'サイバーウェア'],
};

const App = () => {
  const [apiBusy, setApiBusy] = useState(false);
  const startAiWork = () => {
    const run = beginApiWork();
    setIsGenerating(false); setIsImageGenerating(false); setIsAnalyzingImage(false); setFieldGenerating(null);
    setApiBusy(true);
    return run;
  };
  const stopAiWork = () => {
    cancelApiWork();
    setIsGenerating(false); setIsImageGenerating(false); setIsAnalyzingImage(false); setFieldGenerating(null);
    setApiBusy(false);
    imageImportRequestRef.current += 1;
    showStatus('⏹ AI通信を緊急停止しました。入力と取得済み結果は保持しています。送信済み処理の課金は取り消せません。');
  };

  // === API認証 ===
  const [apiKeyInput, setApiKeyInput] = useState('');
  const [selectedEngine, setSelectedEngine] = useState('openai');
  const [openaiTextModel, setTextModelSelection] = useState(DEFAULT_OPENAI_TEXT_MODEL);
  const [isUnlocked, setIsUnlocked] = useState(false);



  // === フォームデータ ===
  const [formData, setFormData] = useState({ ...DEFAULT_FORM_DATA });
  const [lockedFields, setLockedFields] = useState({});
  const [characterLockSnapshot, setCharacterLockSnapshot] = useState(null);
  const [collapsedSections, setCollapsedSections] = useState({});
  const [copied, setCopied] = useState(false);
  const [promptOverride, setPromptOverride] = useState(null);
  const [promptOverrideSource, setPromptOverrideSource] = useState(null);
  const [isPromptDropActive, setIsPromptDropActive] = useState(false);
  const promptFileInputRef = useRef(null);
  const imageImportRequestRef = useRef(0);
  const restoredFormPromptRef = useRef(null);
  const lastArtStyleRef = useRef(null);

  // === 生成状態（APIは明示操作のみ） ===
  const [isGenerating, setIsGenerating] = useState(false);
  const [isImageGenerating, setIsImageGenerating] = useState(false);
  const [isAnalyzingImage, setIsAnalyzingImage] = useState(false);
  const [fieldGenerating, setFieldGenerating] = useState(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [textModelStatus, setTextModelStatus] = useState('未実行');
  const [elapsedTime, setElapsedTime] = useState(0);

  // === 画像結果 ===
  const [generatedImage, setGeneratedImage] = useState(null);
  const [imageModel, setImageModel] = useState('');
  const [textModel, setTextModel] = useState('');
  const [imageError, setImageError] = useState('');
  const [importedImageNotice, setImportedImageNotice] = useState(null);
  const [imageResultStatus, setImageResultStatus] = useState('');

  // === 生成履歴 ===
  const [history, setHistory] = useState([]);

  // === A/B比較モード ===
  const [compareMode, setCompareMode] = useState(false);
  const [activeSlot, setActiveSlot] = useState('A');
  const [slotAData, setSlotAData] = useState(null);
  const [slotBData, setSlotBData] = useState(null);
  const [slotAImage, setSlotAImage] = useState(null);
  const [slotBImage, setSlotBImage] = useState(null);

  // === API認証 ===
  const handleApiKeySubmit = () => {
    const key = apiKeyInput.trim();
    if (selectedEngine === 'gemini' && key.length > 10) {
      setApiKeys(key, '');
      setActiveEngine('gemini');
      setIsUnlocked(true);
    } else if (selectedEngine === 'openai' && key.length > 10) {
      setApiKeys('', key);
      setActiveEngine('openai');
      setIsUnlocked(true);
    } else {
      alert("APIキーが正しく認識できませんでした。Gemini (AIza...) または OpenAI (sk-...) の正しいキーを入力してください。");
    }
  };

  const handleApiKeyChange = (e) => {
    const val = e.target.value;
    setApiKeyInput(val);
    const trimmed = val.trim();
    if (trimmed.startsWith('sk-')) setSelectedEngine('openai');
    else if (trimmed.startsWith('AIza')) setSelectedEngine('gemini');
    else setSelectedEngine(null);
  };

  // 開発中のモジュール再読み込み後も、画面セッション内のキーからAPI接続を復元する。
  const restoreApiSession = () => {
    if (!isUnlocked || !selectedEngine) return false;
    const key = apiKeyInput.trim();
    if (key.length <= 10) return false;
    setApiKeys(selectedEngine === 'gemini' ? key : '', selectedEngine === 'openai' ? key : '');
    setActiveEngine(selectedEngine);
    setOpenAITextModel(openaiTextModel);
    return true;
  };



  // === 現在のフォームデータ ===
  const getCurrentData = () => {
    if (!compareMode) return formData;
    if (activeSlot === 'B') return slotBData || { ...formData };
    return slotAData || formData;
  };
  const currentFormData = getCurrentData();

  // === フォームデータ更新 ===
  const updateFields = useCallback((changes) => {
    if (!Object.keys(changes).length) return;
    if (compareMode && activeSlot === 'B') {
      setSlotBData(prev => ({ ...(prev || formData), ...changes }));
    } else if (compareMode && activeSlot === 'A') {
      setSlotAData(prev => ({ ...(prev || formData), ...changes }));
      setFormData(prev => ({ ...prev, ...changes }));
    } else {
      setFormData(prev => ({ ...prev, ...changes }));
    }
  }, [activeSlot, compareMode, formData]);
  const updateField = (key, value) => updateFields({ [key]: value });

  const toggleLock = useCallback((key) => {
    setLockedFields(prev => ({ ...prev, [key]: !prev[key] }));
    setCharacterLockSnapshot((previous) => {
      if (!previous?.[key]) return previous;
      const next = { ...previous };
      delete next[key];
      return Object.keys(next).length ? next : null;
    });
  }, []);

  // === セクション折りたたみ ===
  const toggleSection = useCallback((sectionId) => {
    setCollapsedSections(prev => ({ ...prev, [sectionId]: !prev[sectionId] }));
  }, []);
  const expandAll = () => setCollapsedSections({});
  const collapseAll = () => {
    const all = {};
    SECTIONS.forEach(s => { all[s.id] = true; });
    setCollapsedSections(all);
  };

  // === プロンプト（APIは叩かない） ===
  const livePrompt = useMemo(() => buildPrompt(currentFormData), [currentFormData]);
  const generatedPrompt = promptOverride ?? livePrompt;
  const promptFileName = useMemo(
    () => createPromptFileName(currentFormData.name),
    [currentFormData.name],
  );

  useEffect(() => {
    if (restoredFormPromptRef.current === livePrompt) {
      restoredFormPromptRef.current = null;
      return;
    }
    restoredFormPromptRef.current = null;
    imageImportRequestRef.current += 1;
    setIsAnalyzingImage(false);
    setImportedImageNotice((previous) => previous?.kind === 'analyzing'
      ? { ...previous, kind: 'form-edited' }
      : previous?.kind === 'restored' || previous?.kind === 'inferred'
        ? { ...previous, kind: 'form-edited' }
        : previous);
    setPromptOverride(null);
    setPromptOverrideSource(null);
  }, [livePrompt]);

  // === ステータス表示 ===
  const statusTimerRef = useRef(null);
  const showStatus = (msg, autoHide = false) => {
    if (msg.startsWith('> [API]')) { const status = getOpenAITextModelStatus(); setTextModelStatus(`選択 ${status.selected} / 試行 ${status.attempted.join(' → ') || '未実行'} / 採用 ${status.adopted || '未採用'}`); }
    if (statusTimerRef.current) clearTimeout(statusTimerRef.current);
    setStatusMessage(msg);
    if (autoHide) {
      statusTimerRef.current = setTimeout(() => setStatusMessage(''), 5000);
    }
  };

  // === 画像生成（明示的ボタンのみ） ===
  const handleImageGenerate = async (profile = null) => {
    if (isImageGenerating || !isUnlocked) return;
    const form = profile
      ? resolveArtStyleProfile(currentFormData, profile, lockedFields, lastArtStyleRef.current)
      : currentFormData;
    const override = profile ? null : promptOverride;
    const prompt = profile ? buildPrompt(form) : generatedPrompt;
    const run = startAiWork();
    restoreApiSession();
    setIsImageGenerating(true);
    setImageError('');
    showStatus('🎨 画像生成中...');
    try {
      const result = await generateImageAI(prompt, (s) => { if (isCurrentApiWork(run)) showStatus(s); });
      if (!isCurrentApiWork(run)) {
        if (profile) throw new DOMException('Stopped', 'AbortError');
        return;
      }
      const rawSrc = `data:${result.mimeType || 'image/png'};base64,${result.base64Img}`;
      // 読み込み・AI推定プロンプトはフォームとは独立。古いフォーム情報を画像へ焼き込まない。
      const composedSrc = override !== null
        ? rawSrc
        : await composeCharacterSheet(rawSrc, form, SYSTEM_VERSION);
      if (!isCurrentApiWork(run)) {
        if (profile) throw new DOMException('Stopped', 'AbortError');
        return;
      }
      const imgSrc = embedCharacterSheetMetadata(
        composedSrc,
        createCharacterSheetMetadata({
          appVersion: SYSTEM_VERSION,
          prompt,
          character: override !== null ? {} : form,
          generation: {
            provider: getActiveEngine(),
            model: result.usedModel,
            ...(override === null ? { width: 1120, height: 1584 } : {}),
          },
        }),
      );
      if (override === null) lastArtStyleRef.current = form.artStyle;
      if (profile) {
        if (compareMode && activeSlot === 'B') setSlotBData(form);
        else {
          setFormData(form);
          if (compareMode) setSlotAData(form);
        }
      }
      if (compareMode && activeSlot === 'B') { setSlotBImage(imgSrc); }
      else { setGeneratedImage(imgSrc); if (compareMode) setSlotAImage(imgSrc); }
      imageImportRequestRef.current += 1;
      setIsAnalyzingImage(false);
      setImportedImageNotice(null);
      setImageResultStatus(!profile && promptOverrideSource === 'inferred'
        ? 'この画像はAI推定プロンプトから新規生成しました。元画像は参照せず、左のフォーム情報も合成していません。'
        : override !== null
          ? 'この画像は読み込んだ設計プロンプトから新規生成しました。左のフォーム情報は合成していません。'
          : 'この画像は現在のフォームから作成した設計プロンプトで新規生成しました。');
      setImageModel(result.usedModel);
      setHistory(prev => [...prev, { image: imgSrc, model: result.usedModel, timestamp: Date.now() }]);
      showStatus(`✅ 画像生成完了 (${result.usedModel})`, true);
      return { name: form.name || '', model: result.usedModel, png: imgSrc };
    } catch (err) {
      if (!isCurrentApiWork(run) || isApiWorkCancelled(err)) {
        if (profile) throw new DOMException('Stopped', 'AbortError');
        return;
      }
      setImageError(err.message);
      showStatus(`❌ ${err.message}`, true);
    } finally { if (isCurrentApiWork(run)) { setIsImageGenerating(false); setApiBusy(false); } }
  };

  const mcpHandlers = useRef(null);
  mcpHandlers.current = {
    async execute(operation, { profile }) {
      if (operation !== 'generate_sheet') throw mcpAppError('OUTPUT_INVALID');
      if (!isUnlocked) throw mcpAppError('API_REQUIRED');
      if (isWorking || apiBusy) throw mcpAppError('APP_BUSY');
      if (profile && Object.keys(profile).some(key => !Object.hasOwn(DEFAULT_FORM_DATA, key))) throw mcpAppError('OUTPUT_INVALID');
      const result = await handleImageGenerate(profile ?? {});
      if (!result) throw mcpAppError('APP_OPERATION_FAILED');
      return result;
    },
    stop: stopAiWork,
    readiness: () => isUnlocked,
  };
  useEffect(() => connectFuruMcp({
    appId: 'character-sheet-maker',
    execute: (...args) => mcpHandlers.current.execute(...args),
    stop: () => mcpHandlers.current.stop(),
    readiness: () => mcpHandlers.current.readiness(),
  }), []);

  // === 単一フィールドAI生成 ===
  const handleFieldAiGenerate = async (fieldKey, fieldLabel) => {
    if (fieldKey === 'artStyle') {
      const style = chooseArtStyle(currentFormData, lockedFields, lastArtStyleRef.current);
      if (style.artStyle) {
        lastArtStyleRef.current = style.artStyle;
        updateFields(style);
        showStatus(`🎨 おまかせ画風: ${style.artStyle}`, true);
      }
      return;
    }
    if (!isUnlocked) return;
    const run = startAiWork();
    restoreApiSession();
    setFieldGenerating(fieldKey);
    showStatus(`🎲 ${fieldLabel} をAI生成中...`);
    try {
      const value = await generateFieldValueAI(fieldKey, fieldLabel, currentFormData, (s) => { if (isCurrentApiWork(run)) showStatus(s); });
      if (!isCurrentApiWork(run)) return;
      updateField(fieldKey, value);
      showStatus(`✅ ${fieldLabel}: ${value}`, true);
    } catch (err) {
      if (!isCurrentApiWork(run) || isApiWorkCancelled(err)) return;
      showStatus(`❌ ${fieldLabel}の生成失敗: ${err.message}`, true);
    } finally { if (isCurrentApiWork(run)) { setFieldGenerating(null); setApiBusy(false); } }
  };

  // === 全項目ランダム（スマート連携付き） ===
  const handleFullRandom = async () => {
    restoreApiSession();
    if (!isUnlocked) return;
    const run = startAiWork();
    setIsGenerating(true);
    showStatus('🎲 全項目ランダム生成中...');
    try {
      const getRandom = (arr) => arr[Math.floor(Math.random() * arr.length)];
      const newData = { ...currentFormData };
      const style = chooseArtStyle(currentFormData, lockedFields, lastArtStyleRef.current);

    // Step 1: 全選択肢フィールドをランダム化
    SECTIONS.forEach(section => {
      section.fields.forEach(field => {
        if (lockedFields[field.key] || ART_STYLE_SETTINGS.includes(field.key)) return;
        const opts = OPTIONS[field.key];
        if (opts && opts.length > 0) {
          newData[field.key] = getRandom(opts);
        }
      });
    });
    Object.assign(newData, style);

    // Step 2: スマート連携（ランダム性を尊重しつつ矛盾だけ防ぐ）
    const currentSex = newData.sex;
    
    // 連携1: 性別ベースの口調・外見・性格の相関
    if (currentSex === '男性') {
      if (!lockedFields.speechStyle && Math.random() < 0.7) newData.speechStyle = getRandom(['標準的（男性寄り）', '乱暴・荒い', '古風・武家言葉', '寡黙（最小限）', '敬語と暴言の混在']);
      if (!lockedFields.bodyBuild && Math.random() < 0.7) newData.bodyBuild = getRandom(['鍛え上げられたアスリート型', '圧倒的な筋肉質', '標準的・バランス重視', '細身（ガリガリ）']);
      if (!lockedFields.voiceType && Math.random() < 0.8) newData.voiceType = getRandom(['低く渋い', 'ハスキー', '堂々とした']);
    } else if (currentSex === '女性') {
      if (!lockedFields.speechStyle && Math.random() < 0.7) newData.speechStyle = getRandom(['標準的（女性寄り）', '丁寧語', 'お嬢様言葉', '早口']);
      if (!lockedFields.bodyBuild && Math.random() < 0.7) newData.bodyBuild = getRandom(['しなやかなモデル体格', '華奢・小柄', '標準的・バランス重視', '小太り・肉感的']);
      if (!lockedFields.voiceType && Math.random() < 0.8) newData.voiceType = getRandom(['高く透明', '甲高い', '囁くような']);
      if (!lockedFields.facialHair) newData.facialHair = '髭なし';
    } else if (currentSex === '無性' || currentSex === '回答なし') {
      if (!lockedFields.speechStyle && Math.random() < 0.6) newData.speechStyle = getRandom(['中性的', '丁寧語', '寡黙（最小限）']);
      if (!lockedFields.bodyBuild && Math.random() < 0.6) newData.bodyBuild = getRandom(['しなやかなモデル体格', '細身（ガリガリ）', '標準的・バランス重視']);
      if (!lockedFields.voiceType && Math.random() < 0.6) newData.voiceType = getRandom(['高く透明', 'ハスキー', '囁くような', '機械的・無感情']);
      if (!lockedFields.facialHair && Math.random() < 0.8) newData.facialHair = '髭なし';
    }

    // 連携2: 年齢 ↔ 体型（幼児系は小柄な体型に制限）
    if (!lockedFields.bodyBuild && CHILD_AGES.includes(newData.ageGroup)) {
      newData.bodyBuild = getRandom(CHILD_BUILDS);
      newData.muscleType = '筋肉強調なし';
    }

    // 連携3: 世界観 ↔ 衣装・武器・エフェクト
    if (newData.eraStyle === '現代・日常・学園') {
      if (!lockedFields.weapon && Math.random() < 0.8) newData.weapon = '武器なし';
      if (!lockedFields.magicEffect) newData.magicEffect = '魔法効果なし';
      if (!lockedFields.auraColor) newData.auraColor = 'オーラなし';
    } else if (newData.eraStyle === '近未来・サイバーパンク') {
      if (!lockedFields.weapon && Math.random() < 0.6) newData.weapon = getRandom(['自動小銃', 'タクティカルナイフ']);
      if (!lockedFields.glassesStyle && Math.random() < 0.5) newData.glassesStyle = 'サイバーゴーグル';
    }
    if (!lockedFields.costume) {
      const compatibleCostumes = ERA_COSTUME_MAP[newData.eraStyle];
      if (compatibleCostumes) newData.costume = getRandom(compatibleCostumes);
    }

    // 連携4: 種族 ↔ 出身・部位・体格
    if (newData.species === 'エルフ') {
      if (!lockedFields.ethnicity) newData.ethnicity = 'エルフ・幻想種';
      if (!lockedFields.bodyBuild && Math.random() < 0.7) newData.bodyBuild = getRandom(['しなやかなモデル体格', '細身（ガリガリ）']);
    } else if (newData.species === 'ドワーフ') {
      if (!lockedFields.ethnicity) newData.ethnicity = 'ドワーフ・剛健種';
      if (!lockedFields.bodyBuild && Math.random() < 0.7) newData.bodyBuild = getRandom(['鍛え上げられたアスリート型', '圧倒的な筋肉質', '小太り・肉感的']);
    } else if (newData.species === '獣人' || newData.species === 'ケモノ') {
      if (!lockedFields.ethnicity) newData.ethnicity = '獣人・ケモノ種';
      if (!lockedFields.subhumanPart) newData.subhumanPart = '獣の耳と尻尾';
    } else if (newData.species === 'サイボーグ' || newData.species === 'アンドロイド') {
      if (!lockedFields.ethnicity) newData.ethnicity = 'サイバーパンク改造種';
      if (!lockedFields.muscleType && Math.random() < 0.5) newData.muscleType = '硬質な人工筋肉';
      // アンドロイド/サイボーグに有機的な特殊部位（悪魔の翼等）が付かないよう制限
      if (!lockedFields.subhumanPart) newData.subhumanPart = getRandom(['特殊部位なし', '背中の機械アーム', '特殊部位なし']);
    } else if (newData.species === '悪魔・魔族') {
      if (!lockedFields.subhumanPart && Math.random() < 0.7) newData.subhumanPart = getRandom(['悪魔の翼', '側頭部の角', '龍の鱗と尾']);
      if (!lockedFields.auraColor && Math.random() < 0.7) newData.auraColor = getRandom(['不気味な紫煙', '深淵の暗黒']);
    } else {
      // 人間などの汎用種族の場合、エルフやドワーフ等の専用出身を弾く
      if (!lockedFields.ethnicity && ['エルフ・幻想種', 'ドワーフ・剛健種', '獣人・ケモノ種', 'サイバーパンク改造種'].includes(newData.ethnicity)) {
        newData.ethnicity = getRandom(['日本・東アジア系', '欧米・コーカソイド系', 'ラテン・ヒスパニック系', 'アフリカ・黒人系統', '中東・アラブ系', '南アジア・インド系', '北欧・バイキング系', '多国籍・混血']);
      }
    }

    // 連携5: 武器 ↔ アクション傾向
    if (!lockedFields.actionTendency) {
      if (newData.weapon === '日本刀') newData.actionTendency = '剣術・刀技';
      else if (['巨大な大剣', '巨大な斧', 'ナックル'].includes(newData.weapon)) newData.actionTendency = '巨大武器・力任せ';
      else if (newData.weapon === '自動小銃') newData.actionTendency = '銃撃戦・射撃';
      else if (newData.weapon === '魔導杖') newData.actionTendency = '魔法詠唱・術式';
      else if (newData.weapon === '武器なし' && Math.random() < 0.5) newData.actionTendency = '近接格闘・体術';
    }

    // 連携6: 性格 ↔ 表情・目つき
    if (!lockedFields.expressionSet) {
      if (newData.personality === '冷静沈着・冷酷') newData.expressionSet = getRandom(['デフォルト（無表情）', '冷徹な目つき']);
      else if (newData.personality === '熱血・直情的') newData.expressionSet = getRandom(['激怒', '不敵な笑み']);
      else if (newData.personality === '臆病・ヘタレ') newData.expressionSet = getRandom(['恐怖', '悲しみ・涙']);
      else if (newData.personality === '快楽主義・狂気') newData.expressionSet = getRandom(['狂気の笑顔', '不敵な笑み']);
    }
    if (!lockedFields.eyeShape) {
      if (newData.personality === '冷静沈着・冷酷') newData.eyeShape = getRandom(['鋭い三白眼', '冷徹な細目']);
      else if (newData.personality === '慈愛・平和主義') newData.eyeShape = '優しいタレ目';
    }

    // 連携7: 身長と体重の算出（BMIベース・年齢種族連動）
    if (!lockedFields.height || !lockedFields.weight) {
      let minH = 160, maxH = 180;
      if (CHILD_AGES.includes(newData.ageGroup)) {
        if (newData.ageGroup.includes('乳幼児')) { minH = 80; maxH = 100; }
        else if (newData.ageGroup.includes('幼児')) { minH = 100; maxH = 120; }
        else if (newData.ageGroup.includes('児童')) { minH = 120; maxH = 145; }
      } else if (newData.ageGroup.includes('少年') || newData.ageGroup.includes('少女')) {
        minH = 145; maxH = 165;
      } else {
        if (newData.sex === '男性') { minH = 165; maxH = 195; }
        else if (newData.sex === '女性') { minH = 150; maxH = 175; }
        else { minH = 155; maxH = 185; }
      }
      if (newData.species === 'ドワーフ') { minH = 110; maxH = 140; }
      if (newData.species === 'エルフ' || newData.species === '吸血鬼') { minH += 5; maxH += 5; }

      let finalH = 170; // 計算用フォールバック
      if (!lockedFields.height) {
        finalH = Math.floor(Math.random() * (maxH - minH + 1) + minH);
        const snappedH = Math.round(finalH / 5) * 5;
        newData.height = `${snappedH}cm`;
      } else {
        finalH = parseInt(newData.height) || 170;
      }

      if (!lockedFields.weight) {
        const hM = finalH / 100;
        let targetBmi = 22;
        if (newData.bodyBuild.includes('細身') || newData.bodyBuild.includes('華奢')) targetBmi = 18;
        else if (newData.bodyBuild.includes('アスリート')) targetBmi = 24;
        else if (newData.bodyBuild.includes('圧倒的な筋肉質')) targetBmi = 28;
        else if (newData.bodyBuild.includes('小太り')) targetBmi = 26;
        else if (newData.bodyBuild.includes('大柄') || newData.bodyBuild.includes('超巨漢') || newData.bodyBuild.includes('重厚な機械化')) targetBmi = 35;

        const variance = 0.9 + (Math.random() * 0.2); // ±10%のブレ
        const w = Math.round(targetBmi * hM * hM * variance);
        const snappedW = Math.round(w / 5) * 5;
        newData.weight = `${snappedW}kg`;
      }
    }

    // Step 3: AIでテキスト系を生成
    showStatus('🤖 AIが名前・台詞を生成中...');
    const aiResult = await generateGachaTextsAI(newData, (s) => { if (isCurrentApiWork(run)) showStatus(s); });

    if (!isCurrentApiWork(run)) return;
    Object.assign(newData, applyRandomProfileText({
      current: newData,
      generated: aiResult,
      lockedFields,
      backupData: BACKUP_DATA,
      random: Math.random,
    }));

    if (compareMode && activeSlot === 'B') { setSlotBData(newData); }
    else { setFormData(newData); if (compareMode) setSlotAData(newData); }
      if (style.artStyle) lastArtStyleRef.current = style.artStyle;
      setTextModel(aiResult ? 'AI' : 'バックアップ');
      showStatus('✅ 全項目ランダム完了！「画像生成」ボタンで画像を生成できます。', true);
    } catch (err) {
      if (!isCurrentApiWork(run) || isApiWorkCancelled(err)) return;
      showStatus(`❌ 全項目ランダム生成失敗: ${err.message}`, true);
    } finally {
      if (isCurrentApiWork(run)) { setIsGenerating(false); setApiBusy(false); }
    }
  };

  // === プリセット ===
  const applyPreset = (preset) => {
    if (characterLockSnapshot) {
      const theme = THEME_PRESETS.find((candidate) => candidate.name === preset.name);
      const newData = applyThemePreset(currentFormData, theme.data, lockedFields);
      if (compareMode && activeSlot === 'B') { setSlotBData(newData); }
      else { setFormData(newData); if (compareMode) setSlotAData(newData); }
      showStatus(`🎭 見た目テーマ「${preset.name}」を適用`, true);
      return;
    }
    const newData = { ...DEFAULT_FORM_DATA, ...preset.data };
    if (compareMode && activeSlot === 'B') { setSlotBData(newData); }
    else { setFormData(newData); if (compareMode) setSlotAData(newData); }
    showStatus(`📦 プリセット「${preset.name}」を適用`, true);
  };

  const copyPrompt = () => {
    navigator.clipboard.writeText(generatedPrompt).then(() => {
      setCopied(true); setTimeout(() => setCopied(false), 2000);
    });
  };

  const handleCharacterLock = () => {
    const result = lockCharacterIdentity(lockedFields);
    setLockedFields(result.lockedFields);
    setCharacterLockSnapshot(result.newlyLocked);
    showStatus('🔒 キャラクターの核となる項目を固定しました', true);
  };

  const handleCharacterUnlock = () => {
    setLockedFields((previous) => releaseCharacterIdentity(previous, characterLockSnapshot));
    setCharacterLockSnapshot(null);
    showStatus('🔓 キャラクター固定を解除しました', true);
  };

  const savePrompt = () => {
    showStatus(`💾 ${promptFileName} のダウンロードを開始しました`, true);
  };

  const clearPrompt = () => {
    imageImportRequestRef.current += 1;
    setIsAnalyzingImage(false);
    setPromptOverride('');
    setPromptOverrideSource(null);
    setImportedImageNotice((previous) => previous ? { ...previous, kind: 'prompt-cleared' } : previous);
    showStatus('🧹 設計プロンプトをクリアしました。項目を変更すると再作成されます。', true);
  };

  const restorePromptFromFile = async (file) => {
    const requestId = ++imageImportRequestRef.current;
    try {
      const { imageDataUrl, metadata } = await importCharacterSheetImage(file);
      if (requestId !== imageImportRequestRef.current) return;
      if (compareMode && activeSlot === 'B') setSlotBImage(imageDataUrl);
      else {
        setGeneratedImage(imageDataUrl);
        if (compareMode) setSlotAImage(imageDataUrl);
      }
      setImageResultStatus('');
      setImageModel(metadata?.generation?.model || '');
      setImageError('');
      if (metadata) {
        setIsAnalyzingImage(false);
        const saved = metadata.character;
        if (saved && FACE_PARTS.some(({ key }) => typeof saved[key] === 'string')) {
          const restored = Object.fromEntries(Object.entries(DEFAULT_FORM_DATA).map(([key, fallback]) => [
            key, typeof saved[key] === 'string' ? saved[key] : fallback,
          ]));
          const restoredLivePrompt = buildPrompt(restored);
          if (restoredLivePrompt !== livePrompt) restoredFormPromptRef.current = restoredLivePrompt;
          updateFields(restored);
        }
        setPromptOverride(metadata.prompt);
        setPromptOverrideSource('restored');
        setImportedImageNotice({ name: file.name, kind: 'restored' });
        showStatus(`✅ ${file.name} を表示し、埋め込み設計プロンプトを復元しました（schema v${metadata.schema_version}）`);
        return;
      }

      setPromptOverride('');
      setPromptOverrideSource(null);
      if (!restoreApiSession()) {
        setImportedImageNotice({ name: file.name, kind: 'missing-key' });
        showStatus(`📂 ${file.name} を表示しました。AI解析にはAPIキーの設定が必要です。`);
        return;
      }
      if (file.size > 14 * 1024 * 1024) {
        setImportedImageNotice({ name: file.name, kind: 'too-large' });
        showStatus(`📂 ${file.name} を表示しました。AI解析は14MB以下のPNG/JPGに対応します。`);
        return;
      }

      const run = startAiWork();
      setIsAnalyzingImage(true);
      setImportedImageNotice({ name: file.name, kind: 'analyzing' });
      showStatus(`🔍 ${file.name}: AI解析中（設計データなし・選択中のAPIへ送信）...`);
      try {
        const result = await inferPromptFromImageAI(imageDataUrl, (status) => {
          if (isCurrentApiWork(run) && requestId === imageImportRequestRef.current) showStatus(`🔍 ${file.name}: ${status}`);
        });
        if (!isCurrentApiWork(run) || requestId !== imageImportRequestRef.current) return;
        setPromptOverride(result.prompt);
        setPromptOverrideSource('inferred');
        setImportedImageNotice({ name: file.name, kind: 'inferred' });
        showStatus(`✅ ${file.name} をAI解析し、推定プロンプトを作成しました（${result.model}）`);
      } catch (error) {
        if (!isCurrentApiWork(run) || requestId !== imageImportRequestRef.current) return;
        setImportedImageNotice({ name: file.name, kind: 'analysis-failed' });
        showStatus(`❌ ${file.name} のAI解析に失敗しました: ${error.message}`);
      } finally {
        if (isCurrentApiWork(run) && requestId === imageImportRequestRef.current) { setIsAnalyzingImage(false); setApiBusy(false); }
      }
    } catch (error) {
      if (requestId === imageImportRequestRef.current) showStatus(`❌ 画像読み込みに失敗しました: ${error.message}`);
    }
  };

  const handlePromptImageDragOver = (event) => {
    if (!Array.from(event.dataTransfer?.types || []).includes('Files')) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
    setIsPromptDropActive(true);
  };

  const handlePromptImageDragLeave = (event) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setIsPromptDropActive(false);
  };

  const handlePromptImageDrop = (event) => {
    event.preventDefault();
    setIsPromptDropActive(false);
    const [file] = Array.from(event.dataTransfer?.files || []);
    if (file) restorePromptFromFile(file);
  };

  const handlePromptImagePaste = (event) => {
    const file = Array.from(event.clipboardData?.files || [])
      .find((item) => item.type === 'image/png' || item.type === 'image/jpeg');
    if (!file) return;
    event.preventDefault();
    restorePromptFromFile(file);
  };

  const handlePromptImageKeyDown = (event) => {
    if (event.target !== event.currentTarget || !['Enter', ' '].includes(event.key)) return;
    event.preventDefault();
    promptFileInputRef.current?.click();
  };

  const handlePromptImageSelect = (event) => {
    const [file] = Array.from(event.target.files || []);
    if (file) restorePromptFromFile(file);
    event.target.value = '';
  };

  const downloadImage = () => {
    if (!displayImage) return;
    try {
      downloadCharacterImage(displayImage, `character_sheet_${Date.now()}.png`);
    } catch {
      setStatusMessage('画像を保存できませんでした。表示中の画像を確認して、もう一度お試しください。');
    }
  };

  // === 履歴 ===
  const loadHistory = (idx) => {
    imageImportRequestRef.current += 1;
    setIsAnalyzingImage(false);
    const item = history[idx];
    if (compareMode && activeSlot === 'B') { setSlotBImage(item.image); }
    else { setGeneratedImage(item.image); if (compareMode) setSlotAImage(item.image); }
    setImageModel(item.model);
    setImportedImageNotice(null);
    setImageResultStatus('生成履歴の画像を表示中です。現在の設計プロンプトと異なる場合があります。');
  };
  const deleteHistory = (idx) => setHistory(prev => prev.filter((_, i) => i !== idx));
  const clearHistory = () => setHistory([]);

  // === A/B ===
  const switchToSlotA = () => setActiveSlot('A');
  const switchToSlotB = () => { setActiveSlot('B'); if (!slotBData) setSlotBData({ ...formData }); };
  const toggleCompare = () => {
    setCompareMode(prev => {
      if (!prev && !slotBData) setSlotBData({ ...formData });
      return !prev;
    });
  };

  const handleReset = () => {
    imageImportRequestRef.current += 1;
    lastArtStyleRef.current = null;
    setIsAnalyzingImage(false);
    setFormData({ ...DEFAULT_FORM_DATA }); setSlotAData(null); setSlotBData(null);
    setSlotAImage(null); setSlotBImage(null); setGeneratedImage(null);
    setImageModel(''); setTextModel(''); setImageError('');
    setImportedImageNotice(null);
    setPromptOverride(null);
    setPromptOverrideSource(null);
    showStatus('🔄 全リセット完了', true);
  };

  const handleApiSwitch = () => {
    imageImportRequestRef.current += 1;
    setIsAnalyzingImage(false);
    setApiKeyInput('');
    setSelectedEngine(null);
    setApiKeys('', '');
    setActiveEngine('gemini');
    setIsUnlocked(false);
  };

  const displayImage = compareMode
    ? (activeSlot === 'B' ? slotBImage : (slotAImage || generatedImage))
    : generatedImage;
  const promptStatusLabel = promptOverride === null
    ? '同期正常'
    : !generatedPrompt
      ? 'クリア済み'
      : promptOverrideSource === 'inferred' ? 'AI推定' : 'PNGから復元';

  const isWorking = isGenerating || isImageGenerating || isAnalyzingImage || fieldGenerating !== null;

  useEffect(() => {
    let timer;
    if (isWorking) {
      timer = setInterval(() => setElapsedTime(prev => prev + 1), 1000);
    } else {
      setElapsedTime(0);
    }
    return () => clearInterval(timer);
  }, [isWorking]);

  // === レンダリング ===
  return (
    <div className="app-container">
      {(isUnlocked || apiBusy) && <div className="emergency-stop-bar"><button id="ai-emergency-stop" type="button" className="ai-emergency-stop" disabled={!apiBusy} aria-label="AI通信を緊急停止" onClick={stopAiWork} title={apiBusy ? '進行中のAI通信を停止します。入力・取得済み結果は保持します。' : '現在停止できるAI通信はありません。'}>■ 緊急停止 / Stop AI</button></div>}
      {/* APIゲート */}
      {!isUnlocked && (
        <div className="api-gate">
          <div className="api-gate-card">
            <div className="api-gate-icon">⚒️</div>
            <h1 className="api-gate-title">{APP_NAME}</h1>
            <p className="api-gate-sub">V{SYSTEM_VERSION} — AI Character Sheet Maker</p>
            
            <div className="engine-tabs" style={{ display: 'flex', gap: '8px', marginBottom: '16px', justifyContent: 'center' }}>
              <button 
                className={`compare-tab ${selectedEngine === 'gemini' ? 'active-a' : ''}`}
                onClick={() => setSelectedEngine('gemini')}
                style={{ flex: 1 }}
              >
                Gemini Engine
              </button>
              <button 
                className={`compare-tab ${selectedEngine === 'openai' ? 'active-b' : ''}`}
                onClick={() => setSelectedEngine('openai')}
                style={{ flex: 1 }}
              >
                OpenAI Engine
              </button>
            </div>

            {selectedEngine === 'openai' && <label>OpenAI テキストモデル
              <select aria-label="OpenAI テキストモデル（接続前）" value={openaiTextModel} onChange={event => {setOpenAITextModel(event.target.value);setTextModelSelection(event.target.value); setTextModelStatus('未実行');}}>
                {OPENAI_TEXT_MODELS.map(model => <option key={model.id} value={model.id}>{model.label} · ${model.inputPriceUsdPerM}/${model.outputPriceUsdPerM} / 100万tokens</option>)}
              </select>
            </label>}
            <input type="password" className="api-gate-input" placeholder="APIキーを入力すると自動判別します"
              value={apiKeyInput} onChange={handleApiKeyChange}
              onKeyDown={(e) => e.key === 'Enter' && handleApiKeySubmit()} />
            
            <button className="api-gate-btn" onClick={handleApiKeySubmit} disabled={!selectedEngine}>
              {selectedEngine ? `🔓 ${selectedEngine === 'gemini' ? 'Gemini' : 'OpenAI'} エンジンで起動` : '🔓 APIキーを入力してください'}
            </button>
            <div className="api-gate-links">
              <a href="https://aistudio.google.com/apikey" target="_blank" rel="noreferrer">🔑 Gemini APIキー取得</a>
              <span className="api-gate-links-sep">|</span>
              <a href="https://platform.openai.com/api-keys" target="_blank" rel="noreferrer">🔑 OpenAI APIキー取得</a>
            </div>
            <p className="api-gate-note">※ APIキーはメモリ内だけで保持し、再読み込み・ページ終了で消去します。<br/>※ API利用時は、キーと処理に必要な文章・画像を選択したGemini／OpenAIへブラウザから直接送信します。API通信はアプリ運営者のサーバーを経由しません。</p>
            <ManualLinks />
            <RelatedApps />
          </div>
        </div>
      )}

      <div className={!isUnlocked ? 'app-locked' : ''}>
          <div className="sticky-top-area">
          {/* ヘッダー */}
          <header className="app-header">
            <div className="header-brand">
              <div className="header-icon">⚒️</div>
              <div>
                <h1 className="header-title">{APP_NAME} <span>V{SYSTEM_VERSION}</span></h1>
                <p className="header-subtitle">AI Character Sheet Maker</p>
              </div>
            </div>
            <div className="header-actions">
              <button className="btn-gacha" onClick={handleFullRandom} disabled={isWorking || !isUnlocked}>
                {isGenerating ? '⏳ 生成中...' : '🎲 全項目ランダム'}
              </button>
              <button className="btn-generate" onClick={() => void handleImageGenerate()} disabled={isWorking || !isUnlocked}>
                {isImageGenerating ? '⏳ 画像生成中...' : '🎨 画像生成'}
              </button>
              <button className="btn-gacha btn-character-lock" onClick={handleCharacterLock} disabled={!!characterLockSnapshot}>
                🔒 キャラ固定
              </button>
              <button className="btn-gacha btn-character-unlock" onClick={handleCharacterUnlock} disabled={!characterLockSnapshot}>
                🔓 固定解除
              </button>
              <button className="btn-icon-only" onClick={handleReset} title="全リセット">↺</button>
              <button className="btn-api-switch" onClick={handleApiSwitch} title="API切替">
                🔄 API切替
              </button>
            </div>
          </header>

          {isUnlocked && selectedEngine === 'openai' && (
            <div className="openai-model-control">
              <label htmlFor="openai-text-model">OpenAI テキストモデル</label>
              <select id="openai-text-model" value={openaiTextModel} disabled={isWorking} onChange={event => { setOpenAITextModel(event.target.value); setTextModelSelection(event.target.value); setTextModelStatus('未実行'); }}>
                {OPENAI_TEXT_MODELS.map(model => <option key={model.id} value={model.id}>{model.label} · 入力 ${model.inputPriceUsdPerM} / 出力 ${model.outputPriceUsdPerM} / 100万tokens</option>)}
              </select>
              <p>初期選択は GPT-6 Luna です。項目生成・テキストガチャは選択モデルから下位へフォールバックします。</p>
              <p>Standard参考単価（USD/100万トークン、{OPENAI_TEXT_PRICE_SNAPSHOT_DATE}時点）</p>
              {openaiTextModel === 'gpt-6.3-astra' && <p>入力272,000トークン超では、要求全体に入力 $16 / キャッシュ読取 $0.80 / 出力 $60（USD/100万トークン）が適用されます。</p>}
              <p>{OPENAI_TEXT_MODELS.find(model => model.id === openaiTextModel)?.description} · 試行・採用モデルは生成ステータスに表示します。</p>
            <p aria-live="polite">{textModelStatus}</p>
            </div>
          )}

          {/* ステータス（生成中は持続表示） */}
          {statusMessage && (
            <div className="inline-status" role="status" aria-live="polite">
              <span title={statusMessage}>{statusMessage} {isWorking ? `[${elapsedTime}s]` : ''}</span>
              <button onClick={() => setStatusMessage('')}>✕</button>
            </div>
          )}

          {/* ツールバー: 完成キャラプリセット + エンジン表示 */}
          <div className="toolbar-row">
            <div className="preset-bar">
                  <span className="preset-label">{characterLockSnapshot ? '見た目テーマ（キャラ固定中）' : '代表キャラ'}</span>
              {PRESETS.map(p => (
                <button key={p.name} className="preset-chip" onClick={() => applyPreset(p)}>
                  {p.icon} {p.name}
                </button>
              ))}
            </div>
            <div className="toolbar-right">
              <span className="feature-badge" title="生成PNGに設計データを保存。PNG/JPGをドロップすると画像を表示し、設計データがあれば復元、なければAIが推定します">
                🧬 PNG設計保存・復元 / PNG・JPG解析
              </span>
              <span className="engine-badge">
                {getActiveEngine() === 'openai' ? '🤖 ChatGPT' : '✨ Gemini'}
              </span>
            </div>
          </div>
        </div>

        <ManualLinks />
            <RelatedApps />

        {/* メイングリッド */}
        <div className="main-grid">
          {/* 左側：設定パネル */}
          <div className={`form-panel${isWorking ? ' form-working' : ''}`}>
            <div className="form-panel-header-ctrl" style={{ display: 'flex', gap: '8px', marginBottom: '1rem' }}>
               <button className="btn-section-ctrl" onClick={expandAll} style={{flex: 1}}>📂 全展開</button>
               <button className="btn-section-ctrl" onClick={collapseAll} style={{flex: 1}}>📁 全折りたたみ</button>
            </div>
            {SECTIONS.map(section => (
              <div key={section.id} style={{ marginBottom: '1rem' }}>
                <div className="section-header" data-color={section.color} onClick={() => toggleSection(section.id)}>
                  {section.label}
                  <span className={`section-collapse-icon${collapsedSections[section.id] ? '' : ' open'}`}>▶</span>
                </div>
                {!collapsedSections[section.id] && (
                  <div className="section-fields">
                    {section.id === 'face' && (
                      <div className="face-preset-controls" role="group" aria-label="顔プリセット">
                        <span className="preset-label">顔プリセット</span>
                        {FACE_PRESETS.map(preset => (
                          <button key={preset.label} type="button" className="preset-chip"
                            onClick={() => updateFields(applyFacePreset(preset, lockedFields))}>
                            {preset.label}
                          </button>
                        ))}
                        <button type="button" className="preset-chip"
                          onClick={() => updateFields(randomFace(currentFormData, lockedFields, OPTIONS.eyeShape))}>
                          顔だけランダム
                        </button>
                      </div>
                    )}
                    {section.fields.map(field => (
                      <FieldInput
                        key={field.key} fieldKey={field.key} label={field.label}
                        value={currentFormData[field.key] || ''} options={OPTIONS[field.key]}
                        type={field.type || 'select'} colorAccent={field.colorAccent}
                        locked={!!lockedFields[field.key]} onChange={updateField}
                        onToggleLock={toggleLock} onAiGenerate={handleFieldAiGenerate}
                        autoLabel={field.key === 'artStyle' ? '画風をおまかせ' : undefined}
                        isGenerating={fieldGenerating === field.key}
                      />
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>

          {/* 右側 */}
          <div className="right-column">
            {/* プロンプト */}
            <div className="prompt-panel">
              <div className="prompt-header">
                <div className="prompt-title-group">
                  <div className="prompt-icon-box">⚡</div>
                  <div>
                    <p className="prompt-title">設計プロンプト</p>
                    <p className="prompt-subtitle">リアルタイム更新・PNG復元・AI画像解析</p>
                  </div>
                </div>
                <div className="prompt-actions">
                  <button className="btn-clear-prompt" onClick={clearPrompt} disabled={!generatedPrompt}>🧹 クリア</button>
                  <a
                    className="btn-save-prompt"
                    href={createPromptDownloadUrl(generatedPrompt)}
                    download={promptFileName}
                    onClick={savePrompt}
                  >💾 保存</a>
                  <button className="btn-copy" title="表示中の設計プロンプトをコピー（画像生成用）" onClick={copyPrompt}>{copied ? '✓ Copy済' : '📋 テキストCopy'}</button>
                </div>
              </div>
              <div className="prompt-content">
                {generatedPrompt
                  ? <pre className="prompt-text">{generatedPrompt}</pre>
                  : <p className="prompt-empty">プロンプトはクリアされています。項目を変更すると再作成されます。</p>}
              </div>
              {generatedPrompt && (promptOverrideSource === 'restored' || promptOverrideSource === 'inferred') && (
                <p className="prompt-origin-note" role="status">
                  {promptOverrideSource === 'restored'
                    ? 'このプロンプトは、読み込んだPNG内の設計データから復元しました。'
                    : 'このプロンプトは、読み込んだ画像をAIが解析して推定したものです。元のプロンプトではなく、同じ画像の再現も保証しません。'}
                </p>
              )}
              <div className="status-bar">
                <div className="status-item"><span style={{ color: 'var(--emerald)' }}>●</span> {promptStatusLabel}</div>
                <div className="status-item"><span style={{ color: 'var(--rose)' }}>●</span> {currentFormData.sex} / {currentFormData.species}</div>
                {textModel && <div className="status-item"><span style={{ color: 'var(--cyan)' }}>●</span> TXT: {textModel}</div>}
                {imageModel && <div className="status-item"><span style={{ color: 'var(--amber)' }}>●</span> IMG: {imageModel}</div>}
              </div>
            </div>

            {/* 画像スクロールエリア */}
            <div className="image-scroll-area">
              {/* 画像パネル */}
              <div className="image-panel">
                <div className="image-panel-header">
                <p className="image-panel-title">🎨 生成結果・画像ドロップ（PNG/JPG）</p>
                {isImageGenerating && <span className="animate-pulse" style={{ fontSize: '0.7rem', color: 'var(--amber)' }}>◉ 画像鋳造中... ({elapsedTime}s)</span>}
              </div>
              {/* A/B比較タブ（画像パネル直下に配置） */}
              {compareMode && (
                <div className="compare-tabs-container" style={{ margin: '0 0 8px 0' }}>
                  <div className="compare-tabs">
                    <button className={`compare-tab${activeSlot === 'A' ? ' active-a' : ''}`} onClick={switchToSlotA}>
                      🅰️ スロットA{activeSlot === 'A' ? '（表示中）' : ''}
                    </button>
                    <button className={`compare-tab${activeSlot === 'B' ? ' active-b' : ''}`} onClick={switchToSlotB}>
                      🅱️ スロットB{activeSlot === 'B' ? '（表示中）' : ''}
                    </button>
                  </div>
                </div>
              )}
              <input
                ref={promptFileInputRef}
                className="visually-hidden"
                type="file"
                accept="image/png,image/jpeg,.png,.jpg,.jpeg"
                onChange={handlePromptImageSelect}
                tabIndex="-1"
              />
              <div
                className={`image-drop-zone${isPromptDropActive ? ' is-dragging' : ''}`}
                role="button"
                tabIndex="0"
                aria-label="PNG/JPGを表示し設計プロンプトを復元またはAI推定"
                onDragOver={handlePromptImageDragOver}
                onDragLeave={handlePromptImageDragLeave}
                onDrop={handlePromptImageDrop}
                onPaste={handlePromptImagePaste}
                onKeyDown={handlePromptImageKeyDown}
              >
                {isPromptDropActive && <div className="image-drop-overlay">この画像を表示し、設計プロンプトを復元またはAI推定します</div>}
                {compareMode ? (
                  <div className="compare-mode">
                    <div className={`compare-slot${activeSlot === 'A' ? ' active' : ''}`} onClick={switchToSlotA}>
                      <span className="compare-slot-label">A</span>
                      <div className="image-result">
                        {(slotAImage || generatedImage) ? <img src={slotAImage || generatedImage} alt="A" /> : <div className="image-placeholder">スロットA</div>}
                      </div>
                    </div>
                    <div className={`compare-slot${activeSlot === 'B' ? ' active' : ''}`} onClick={switchToSlotB}>
                      <span className="compare-slot-label" style={{ background: 'var(--rose)' }}>B</span>
                      <div className="image-result">
                        {slotBImage ? <img src={slotBImage} alt="B" /> : <div className="image-placeholder">スロットB</div>}
                      </div>
                    </div>
                  </div>
                ) : (
                  <div className="image-result">
                    {displayImage ? <img src={displayImage} alt="生成結果" />
                      : imageError ? <div className="image-placeholder" style={{ color: 'var(--rose)' }}>⚠️ {imageError}</div>
                      : <div className="image-placeholder">「🎨 画像生成」ボタンを押すと画像が生成されます</div>}
                  </div>
                )}
                <div className="image-drop-hint">PNG/JPGをドロップ / Enterで選択 → 画像を表示・プロンプト更新（データなしはAI解析・API使用）</div>
              </div>
              {imageResultStatus && <div className="image-import-notice" role="status">{imageResultStatus}</div>}
              {importedImageNotice && (
                <div className="image-import-notice" role="status">
                  📂 読み込み画像: {importedImageNotice.name} を表示中。
                  {importedImageNotice.kind === 'restored' && ' 埋め込み設計プロンプトを復元しました。'}
                  {importedImageNotice.kind === 'analyzing' && ' 設計データがないためAI解析中です（画像を選択中のAPIへ送信）。'}
                  {importedImageNotice.kind === 'inferred' && ' AIが画像から推定したプロンプトに更新しました。元のプロンプトと同一とは限りません。'}
                  {importedImageNotice.kind === 'missing-key' && ' 設計データがありません。AI解析にはAPIキーが必要です。'}
                  {importedImageNotice.kind === 'too-large' && ' 設計データがありません。14MBを超えるためAI解析できません。'}
                  {importedImageNotice.kind === 'analysis-failed' && ' 設計データがありません。AI解析に失敗したためプロンプトは更新されていません。'}
                  {importedImageNotice.kind === 'form-edited' && ' フォーム変更によりプロンプトは現在の設定に戻りました。'}
                  {importedImageNotice.kind === 'prompt-cleared' && ' プロンプトはクリアされています。'}
                </div>
              )}
              <div className="image-actions">
                <button className="btn-download" onClick={downloadImage} disabled={!displayImage}>📥 ダウンロード</button>
                <button className="btn-regen" onClick={() => void handleImageGenerate()} disabled={isWorking || !isUnlocked}>🔄 {compareMode ? `スロット${activeSlot} 再生成` : '再生成'}</button>
                <button className={`btn-compare-toggle${compareMode ? ' active' : ''}`} onClick={toggleCompare}>
                  {compareMode ? '🔀 A/B比較 ON' : '🔀 A/B比較'}
                </button>
              </div>
            </div>

            {/* 履歴 */}
            {history.length > 0 && (
              <div className="history-panel">
                <div className="history-header">
                  <p className="history-title">📜 生成履歴 ({history.length})</p>
                  <button className="btn-history-clear" onClick={clearHistory}>🗑️ 全削除</button>
                </div>
                <div className="history-grid">
                  {history.map((item, idx) => (
                    <div key={idx} className="history-thumb-wrap">
                      <div className="history-thumb" onClick={() => loadHistory(idx)}><img src={item.image} alt={`#${idx+1}`} /></div>
                      <button className="history-delete-btn" onClick={() => deleteHistory(idx)}>✕</button>
                    </div>
                  ))}
                </div>
              </div>
            )}
            </div>
          </div>
        </div>
        <footer className="app-footer"><p>{APP_NAME} V{SYSTEM_VERSION} © 2026</p></footer>
      </div>
    </div>
  );
};

export default App;
