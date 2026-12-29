import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CHARACTER_CREATOR_PRICE,
  REDEEM_CODES,
  STORY_CHAPTER_COIN_REWARD,
  STORY_LEVEL_COIN_REWARD,
  assignRoleByRoomAction,
  canHostStartMatch,
  canSelectCharacterSlot,
  computeStoryCoinReward,
  interpolateRemotePosition,
  normalizeRedeemCode,
  purchaseShopItem,
  redeemPromoCode,
  resetLobbyAfterMatch,
  shouldAcceptSequencedPacket,
  shouldResetReadyOnCharacterChange,
  validateCustomCharacter,
} from './mfOnlineAndShop';

test('assignRoleByRoomAction binds creator to P1 and joiner to P2', () => {
  assert.equal(assignRoleByRoomAction('create'), 'p1');
  assert.equal(assignRoleByRoomAction('join'), 'p2');
});

test('canSelectCharacterSlot strictly locks rival selection during online matches', () => {
  assert.equal(canSelectCharacterSlot(true, 'p1', 1), true);
  assert.equal(canSelectCharacterSlot(true, 'p1', 2), false);
  assert.equal(canSelectCharacterSlot(true, 'p2', 2), true);
  assert.equal(canSelectCharacterSlot(true, 'p2', 1), false);
  assert.equal(canSelectCharacterSlot(false, null, 1), true);
  assert.equal(canSelectCharacterSlot(false, null, 2), true);
});

test('changing character resets ready state in online rooms', () => {
  assert.equal(shouldResetReadyOnCharacterChange(true, true, 'thor', 'ironman'), true);
  assert.equal(shouldResetReadyOnCharacterChange(true, true, 'thor', 'thor'), false);
  assert.equal(shouldResetReadyOnCharacterChange(true, false, 'thor', 'ironman'), false);
  assert.equal(shouldResetReadyOnCharacterChange(false, true, 'thor', 'ironman'), false);
});

test('shouldAcceptSequencedPacket drops old packets and packets from previous matches', () => {
  assert.equal(shouldAcceptSequencedPacket(2, 10, 1, 99), false);
  assert.equal(shouldAcceptSequencedPacket(2, 10, 2, 10), false);
  assert.equal(shouldAcceptSequencedPacket(2, 10, 2, 9), false);
  assert.equal(shouldAcceptSequencedPacket(2, 10, 2, 11), true);
});

test('interpolateRemotePosition smoothly blends normal drift and snaps teleports', () => {
  const smooth = interpolateRemotePosition({
    currentX: 200,
    currentY: 500,
    targetX: 240,
    targetY: 500,
    vx: 2,
    vy: 0,
    dtSec: 0.016,
    ageMs: 25,
  });
  assert.equal(smooth.snapped, false);
  assert.ok(smooth.x > 200 && smooth.x < 245);

  const snap = interpolateRemotePosition({
    currentX: 200,
    currentY: 500,
    targetX: 600,
    targetY: 500,
    vx: 0,
    vy: 0,
    dtSec: 0.016,
    ageMs: 10,
  });
  assert.equal(snap.snapped, true);
  assert.equal(snap.x, 600);
});

test('canHostStartMatch and resetLobbyAfterMatch allow consecutive online matches', () => {
  const lobby = {
    roomCode: 'ABC123',
    role: 'p1' as const,
    connected: true,
    inMatch: false,
    matchId: 1,
    p1Char: 'thor',
    p2Char: 'ironman',
    p1Ready: true,
    p2Ready: true,
    stage: 'avengers_tower',
  };
  assert.equal(canHostStartMatch(lobby), true);
  assert.equal(canHostStartMatch({ ...lobby, role: 'p2' }), false);
  assert.equal(canHostStartMatch({ ...lobby, inMatch: true }), false);
  assert.equal(canHostStartMatch({ ...lobby, p2Ready: false }), false);

  const afterMatch = resetLobbyAfterMatch({ ...lobby, inMatch: true });
  assert.equal(afterMatch.inMatch, false);
  assert.equal(afterMatch.p1Ready, false);
  assert.equal(afterMatch.p2Ready, false);
  assert.equal(canHostStartMatch(afterMatch), false);
  assert.equal(canHostStartMatch({ ...afterMatch, p1Ready: true, p2Ready: true }), true);
});

test('computeStoryCoinReward awards 100 per level and +500 bonus per chapter', () => {
  assert.equal(STORY_LEVEL_COIN_REWARD, 100);
  assert.equal(STORY_CHAPTER_COIN_REWARD, 500);
  assert.deepEqual(computeStoryCoinReward({ wonLevel: false, clearedChapter: false }), {
    levelCoins: 0,
    chapterCoins: 0,
    totalCoins: 0,
  });
  assert.deepEqual(computeStoryCoinReward({ wonLevel: true, clearedChapter: false }), {
    levelCoins: 100,
    chapterCoins: 0,
    totalCoins: 100,
  });
  assert.deepEqual(computeStoryCoinReward({ wonLevel: true, clearedChapter: true }), {
    levelCoins: 100,
    chapterCoins: 500,
    totalCoins: 600,
  });
});

test('purchaseShopItem validates coins, duplicate purchases, and 20k creator price', () => {
  const creator = {
    id: 'char_creator',
    category: 'creator' as const,
    name: 'Character Creator',
    description: 'Create custom fighters',
    price: CHARACTER_CREATOR_PRICE,
  };
  assert.equal(CHARACTER_CREATOR_PRICE, 20000);
  assert.equal(purchaseShopItem({ coins: 19999, ownedItems: [], item: creator }).reason, 'insufficient_coins');

  const bought = purchaseShopItem({ coins: 20500, ownedItems: [], item: creator });
  assert.equal(bought.ok, true);
  assert.equal(bought.coins, 500);
  assert.deepEqual(bought.ownedItems, ['char_creator']);

  const dup = purchaseShopItem({ coins: 30000, ownedItems: bought.ownedItems, item: creator });
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, 'already_owned');
});

test('validateCustomCharacter enforces creator unlock, name length, and balanced stat budget', () => {
  assert.equal(validateCustomCharacter({ name: 'Nova' }, false).ok, false);
  assert.equal(validateCustomCharacter({ name: 'X' }, true).ok, false);

  const created = validateCustomCharacter(
    {
      name: 'nova roja',
      baseChar: 'ironman',
      primaryColor: '#dc2626',
      secondaryColor: '#facc15',
      energyColor: '#38bdf8',
      aura: 'cosmic',
      maskStyle: 'visor',
      hasCape: true,
      hpBonus: 6,
      atkBonus: 8,
      speedBonus: 5,
    },
    true
  );
  assert.equal(created.ok, true);
  assert.equal(created.character?.name, 'NOVA ROJA');
  assert.equal(
    (created.character?.hpBonus || 0) +
      (created.character?.atkBonus || 0) +
      (created.character?.speedBonus || 0),
    10
  );
});

test('redeemPromoCode awards FIRSTCODE (1k), DOOMSDAY (2k), INFINITY WAR (1.5k), ENDGAME (1.75k), FREECOINS (500), REVAMPEDANIMS (1k) once each', () => {
  assert.equal(REDEEM_CODES.FIRSTCODE, 1000);
  assert.equal(REDEEM_CODES.DOOMSDAY, 2000);
  assert.equal(REDEEM_CODES['INFINITY WAR'], 1500);
  assert.equal(REDEEM_CODES.ENDGAME, 1750);
  assert.equal(REDEEM_CODES.FREECOINS, 500);
  assert.equal(REDEEM_CODES.REVAMPEDANIMS, 1000);
  assert.equal(normalizeRedeemCode('  infinity   war '), 'INFINITY WAR');

  const empty = redeemPromoCode({ rawCode: '   ', coins: 0, redeemedCodes: [] });
  assert.equal(empty.ok, false);
  assert.equal(empty.reason, 'empty');

  const invalid = redeemPromoCode({ rawCode: 'NOTACODE', coins: 0, redeemedCodes: [] });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.reason, 'invalid');

  const r1 = redeemPromoCode({ rawCode: 'firstcode', coins: 200, redeemedCodes: [] });
  assert.equal(r1.ok, true);
  assert.equal(r1.reward, 1000);
  assert.equal(r1.coins, 1200);

  const dup = redeemPromoCode({ rawCode: 'FIRSTCODE', coins: r1.coins, redeemedCodes: r1.redeemedCodes });
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, 'already_redeemed');

  const r2 = redeemPromoCode({ rawCode: 'Doomsday', coins: r1.coins, redeemedCodes: r1.redeemedCodes });
  assert.equal(r2.ok, true);
  assert.equal(r2.reward, 2000);
  assert.equal(r2.coins, 3200);

  const r3 = redeemPromoCode({ rawCode: '  infinity   war ', coins: r2.coins, redeemedCodes: r2.redeemedCodes });
  assert.equal(r3.ok, true);
  assert.equal(r3.reward, 1500);
  assert.equal(r3.coins, 4700);

  const r4 = redeemPromoCode({ rawCode: 'endgame', coins: r3.coins, redeemedCodes: r3.redeemedCodes });
  assert.equal(r4.ok, true);
  assert.equal(r4.reward, 1750);
  assert.equal(r4.coins, 6450);

  const dup4 = redeemPromoCode({ rawCode: 'ENDGAME', coins: r4.coins, redeemedCodes: r4.redeemedCodes });
  assert.equal(dup4.ok, false);
  assert.equal(dup4.reason, 'already_redeemed');

  const r5 = redeemPromoCode({ rawCode: 'freecoins', coins: r4.coins, redeemedCodes: r4.redeemedCodes });
  assert.equal(r5.ok, true);
  assert.equal(r5.reward, 500);
  assert.equal(r5.coins, 6950);

  const r6 = redeemPromoCode({ rawCode: 'REVAMPEDANIMS', coins: r5.coins, redeemedCodes: r5.redeemedCodes });
  assert.equal(r6.ok, true);
  assert.equal(r6.reward, 1000);
  assert.equal(r6.coins, 7950);

  const dup6 = redeemPromoCode({ rawCode: 'revampedanims', coins: r6.coins, redeemedCodes: r6.redeemedCodes });
  assert.equal(dup6.ok, false);
  assert.equal(dup6.reason, 'already_redeemed');

  assert.deepEqual(r6.redeemedCodes, ['FIRSTCODE', 'DOOMSDAY', 'INFINITY WAR', 'ENDGAME', 'FREECOINS', 'REVAMPEDANIMS']);
});
