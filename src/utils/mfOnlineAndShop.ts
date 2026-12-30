export type OnlineRole = 'p1' | 'p2';

export interface RemoteFighterState {
  matchId: number;
  seq: number;
  slot: 1 | 2;
  charKey: string;
  x: number;
  y: number;
  vx: number;
  vy: number;
  facing: -1 | 1;
  blocking: boolean;
  isGrounded: boolean;
  attackTimer: number;
  attackType: string;
  dashTimer: number;
  specialActiveTimer: number;
  stunTimer: number;
  koDefeated?: boolean;
  hp?: number;
  energy?: number;
  sentAt: number;
}

export interface LobbyState {
  roomCode: string;
  role: OnlineRole;
  connected: boolean;
  inMatch: boolean;
  matchId: number;
  p1Char: string;
  p2Char: string;
  p1Ready: boolean;
  p2Ready: boolean;
  stage: string;
}

export interface ShopItem {
  id: string;
  category: 'aspects' | 'menu' | 'skins' | 'stages' | 'creator';
  name: string;
  description: string;
  price: number;
  targetChar?: string;
  accent?: string;
  bg?: string;
  stageKey?: string;
}

export interface CustomCharacter {
  id: string;
  name: string;
  baseChar: string;
  passive?: 'none' | 'regen' | 'surge' | 'armor' | 'fury' | 'phantom';
  bodyType?: 'hero' | 'heavy' | 'slim';
  primaryColor: string;
  secondaryColor: string;
  accentColor?: string;
  energyColor: string;
  capeColor?: string;
  skinColor?: string;
  hairColor?: string;
  aura: 'none' | 'lightning' | 'fire' | 'cosmic' | 'shadow';
  effect?: string;
  effectPower?: number;
  maskStyle: 'classic' | 'visor' | 'hood' | 'crown';
  faceStyle?: string;
  hairStyle?: string;
  eyeStyle?: string;
  facialMark?: string;
  emblem?: string;
  capeStyle?: string;
  weapon?: string;
  animStyle?: string;
  defaultReaction?: string;
  hasCape: boolean;
  hpBonus: number;
  atkBonus: number;
  speedBonus: number;
}

export const STORY_LEVEL_COIN_REWARD = 100;
export const STORY_CHAPTER_COIN_REWARD = 500;
export const CHARACTER_CREATOR_PRICE = 20000;

export const REDEEM_CODES: Readonly<Record<string, number>> = {
  FIRSTCODE: 1000,
  DOOMSDAY: 2000,
  'INFINITY WAR': 1500,
  ENDGAME: 1750,
  FREECOINS: 500,
  REVAMPEDANIMS: 1000,
};

export function assignRoleByRoomAction(action: 'create' | 'join'): OnlineRole {
  return action === 'create' ? 'p1' : 'p2';
}

export function canSelectCharacterSlot(
  inOnlineRoom: boolean,
  role: OnlineRole | null,
  targetSlot: 1 | 2
): boolean {
  if (!inOnlineRoom || !role) return true;
  if (role === 'p1') return targetSlot === 1;
  return targetSlot === 2;
}

export function shouldResetReadyOnCharacterChange(
  inOnlineRoom: boolean,
  wasReady: boolean,
  prevChar: string,
  nextChar: string
): boolean {
  if (!inOnlineRoom || !wasReady) return false;
  return prevChar !== nextChar;
}

export function shouldAcceptSequencedPacket(
  activeMatchId: number,
  lastSeq: number,
  pktMatchId: number,
  pktSeq: number
): boolean {
  if (!Number.isFinite(pktMatchId) || !Number.isFinite(pktSeq)) return false;
  if (pktMatchId !== activeMatchId) return false;
  return pktSeq > lastSeq;
}

export function interpolateRemotePosition(params: {
  currentX: number;
  currentY: number;
  targetX: number;
  targetY: number;
  vx: number;
  vy: number;
  dtSec: number;
  ageMs: number;
  snapDistance?: number;
  blendRate?: number;
}): { x: number; y: number; snapped: boolean } {
  const snapDist = params.snapDistance ?? 190;
  const blendRate = params.blendRate ?? 16;
  const cappedLeadSec = Math.max(0, Math.min(0.085, params.ageMs / 1000));
  const predX = params.targetX + params.vx * 60 * cappedLeadSec * 0.55;
  const predY = params.targetY + params.vy * 60 * cappedLeadSec * 0.25;
  const dx = predX - params.currentX;
  const dy = predY - params.currentY;
  const dist = Math.hypot(dx, dy);

  if (dist > snapDist) {
    return { x: params.targetX, y: params.targetY, snapped: true };
  }
  const alpha = 1 - Math.exp(-blendRate * Math.max(0.001, Math.min(0.05, params.dtSec)));
  return {
    x: params.currentX + dx * alpha,
    y: params.currentY + dy * alpha,
    snapped: false,
  };
}

export function canHostStartMatch(state: LobbyState): boolean {
  return (
    state.role === 'p1' &&
    state.connected &&
    !state.inMatch &&
    Boolean(state.roomCode) &&
    state.p1Ready &&
    state.p2Ready
  );
}

export function resetLobbyAfterMatch(state: LobbyState): LobbyState {
  return {
    ...state,
    inMatch: false,
    p1Ready: false,
    p2Ready: false,
  };
}

export function computeStoryCoinReward(params: {
  wonLevel: boolean;
  clearedChapter: boolean;
}): { levelCoins: number; chapterCoins: number; totalCoins: number } {
  const levelCoins = params.wonLevel ? STORY_LEVEL_COIN_REWARD : 0;
  const chapterCoins = params.wonLevel && params.clearedChapter ? STORY_CHAPTER_COIN_REWARD : 0;
  return { levelCoins, chapterCoins, totalCoins: levelCoins + chapterCoins };
}

export function purchaseShopItem(params: {
  coins: number;
  ownedItems: string[];
  item: ShopItem;
}): { ok: boolean; reason?: 'already_owned' | 'insufficient_coins'; coins: number; ownedItems: string[] } {
  if (params.ownedItems.includes(params.item.id)) {
    return { ok: false, reason: 'already_owned', coins: params.coins, ownedItems: params.ownedItems };
  }
  if (params.item.price > 0 && params.coins < params.item.price) {
    return { ok: false, reason: 'insufficient_coins', coins: params.coins, ownedItems: params.ownedItems };
  }
  return {
    ok: true,
    coins: Math.max(0, params.coins - params.item.price),
    ownedItems: [...params.ownedItems, params.item.id],
  };
}

export function validateCustomCharacter(
  input: Partial<CustomCharacter>,
  hasCreatorAccess: boolean
): { ok: boolean; error?: string; character?: CustomCharacter } {
  if (!hasCreatorAccess) {
    return { ok: false, error: 'Unlock Character Creator in the Shop (20,000 coins).' };
  }
  const name = String(input.name || '').trim().toUpperCase().slice(0, 18);
  if (name.length < 2) {
    return { ok: false, error: 'Ingresa un nombre de al menos 2 caracteres.' };
  }
  const baseChar = String(input.baseChar || 'ironman').trim();
  const hex = /^#[0-9a-f]{6}$/i;
  const primaryColor = hex.test(String(input.primaryColor || '')) ? String(input.primaryColor) : '#ef4444';
  const secondaryColor = hex.test(String(input.secondaryColor || '')) ? String(input.secondaryColor) : '#facc15';
  const energyColor = hex.test(String(input.energyColor || '')) ? String(input.energyColor) : '#38bdf8';
  const allowedAuras = new Set(['none', 'lightning', 'fire', 'cosmic', 'shadow']);
  const aura = (allowedAuras.has(String(input.aura)) ? input.aura : 'cosmic') as CustomCharacter['aura'];
  const allowedMasks = new Set(['classic', 'visor', 'hood', 'crown']);
  const maskStyle = (allowedMasks.has(String(input.maskStyle)) ? input.maskStyle : 'classic') as CustomCharacter['maskStyle'];

  // Enforce fair balanced stat budget (sum <= 10)
  const hpBonus = Math.max(0, Math.min(10, Math.round(Number(input.hpBonus) || 0)));
  const atkBonus = Math.max(0, Math.min(10 - hpBonus, Math.round(Number(input.atkBonus) || 0)));
  const speedBonus = Math.max(0, Math.min(10 - hpBonus - atkBonus, Math.round(Number(input.speedBonus) || 0)));

  return {
    ok: true,
    character: {
      id: String(input.id || `custom_${Date.now().toString(36)}`).replace(/[^a-z0-9_]/gi, ''),
      name,
      baseChar,
      primaryColor,
      secondaryColor,
      energyColor,
      aura,
      maskStyle,
      hasCape: Boolean(input.hasCape),
      hpBonus,
      atkBonus,
      speedBonus,
    },
  };
}

export function normalizeRedeemCode(raw: string): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/\s+/g, ' ');
}

export function redeemPromoCode(params: {
  rawCode: string;
  coins: number;
  redeemedCodes: string[];
}): {
  ok: boolean;
  reason?: 'empty' | 'invalid' | 'already_redeemed';
  code?: string;
  reward?: number;
  coins: number;
  redeemedCodes: string[];
} {
  const code = normalizeRedeemCode(params.rawCode);
  const currentCoins = Math.max(0, Math.floor(Number(params.coins) || 0));
  const used = Array.isArray(params.redeemedCodes)
    ? params.redeemedCodes.map(normalizeRedeemCode)
    : [];

  if (!code) {
    return { ok: false, reason: 'empty', coins: currentCoins, redeemedCodes: used };
  }
  const reward = Object.prototype.hasOwnProperty.call(REDEEM_CODES, code)
    ? REDEEM_CODES[code]
    : 0;
  if (!reward) {
    return { ok: false, reason: 'invalid', code, coins: currentCoins, redeemedCodes: used };
  }
  if (used.includes(code)) {
    return { ok: false, reason: 'already_redeemed', code, coins: currentCoins, redeemedCodes: used };
  }
  return {
    ok: true,
    code,
    reward,
    coins: currentCoins + reward,
    redeemedCodes: [...used, code],
  };
}
