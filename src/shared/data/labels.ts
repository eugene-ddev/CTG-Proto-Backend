import { COMBAT, EFFECTS, equipmentAbility, getItem, weaponPerk, weaponStrike } from './catalog';
import { ARTIFACT_MANA_COST, MAX_ARTIFACT_LEVEL, artifactCharges, artifactRadius, artifactTargetLimit } from './artifacts';
import { bypassFor, chainDepth } from '../core/spread';
import type { ArtifactEffect, ArtifactSettings, Blueprint, BlueprintVariant, EffectId, Item, Stat, WeaponPattern, WeaponPerk } from './types';

export const STAT_LABEL: Record<Stat, string> = {
  Armor: 'Броня',
  Strength: 'Сила',
  Dexterity: 'Ловкость',
  Intelligence: 'Интеллект',
  Stamina: 'Выносливость',
  Luck: 'Удача',
};

/** Родительный падеж — «скейлится от силы». */
export const STAT_LABEL_GEN: Record<Stat, string> = {
  Armor: 'брони',
  Strength: 'силы',
  Dexterity: 'ловкости',
  Intelligence: 'интеллекта',
  Stamina: 'выносливости',
  Luck: 'удачи',
};

export const turns = (n: number) => `${n} ${n % 10 === 1 && n % 100 !== 11 ? 'ход' : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 10 || n % 100 >= 20) ? 'хода' : 'ходов'}`;

const chargeCount = (n: number) => `${n} ${n === 1 ? 'заряд' : n >= 2 && n <= 4 ? 'заряда' : 'зарядов'}`;

export function artifactUpgradeText(effect: ArtifactEffect, level: number): string {
  if (effect.kind === 'inflict') return `Радиус ${artifactRadius(level)} · до ${artifactTargetLimit(level)} кубов`;
  return chargeCount(artifactCharges(effect.kind, level));
}

export const ARTIFACT_TRIGGER_LABEL: Record<ArtifactSettings['trigger'], string> = {
  first: 'Первый куб', half: 'Половина кубов', all: 'Все кубы',
};

const artifactManaLabel = (settings?: ArtifactSettings) => settings
  ? String(ARTIFACT_MANA_COST[settings.trigger])
  : `${ARTIFACT_MANA_COST.all}–${ARTIFACT_MANA_COST.first}`;

const round1 = (v: number) => Math.round(v * 10) / 10;

/** Короткая строка под названием: главное о предмете. */
export function itemSummary(item: Item, artifactSettings?: ArtifactSettings): string {
  switch (item.kind) {
    case 'weapon': {
      const strike = weaponStrike(item);
      return `урон ${round1(item.ability.damage * strike.multiplier)}${strike.hits > 1 ? ` ×${strike.hits}` : ''} · КД ${item.ability.cooldown}`;
    }
    case 'artifact': {
      const effect = item.artifact;
      if (!effect) return `${item.ability.manaCost} маны`;
      const elemental = effect.kind === 'inflict' ? EFFECTS[effect.element] : undefined;
      const progress = artifactUpgradeText(effect, item.itemLevel);
      const info = elemental ? `${elemental.name.toLowerCase()} · ${turns(elemental.duration)} · ${progress.toLowerCase()}` : progress;
      return `${artifactManaLabel(artifactSettings)} маны · ${info}`;
    }
    case 'gem':
      return item.effects.map((e) => EFFECTS[e].name.toLowerCase()).join(', ');
    case 'bag':
      return item.unused ? 'не используется' : `${item.capacity} слотов`;
    case 'potion':
      return `+${item.restoreAmount} ${STAT_LABEL_GEN[item.restoreStat]}`;
    case 'resource':
      return `ресурс · стопка до ${item.maxStack}`;
  }
}

export function blueprintSummary(bp: Blueprint): string {
  if (bp.kind === 'character') {
    const hands = bp.slots.filter((s) => s.type === 'Hand').length;
    const arts = bp.slots.filter((s) => s.type === 'Artifact').length;
    return `категория ${bp.category} · ${hands} руки, ${arts} арт.`;
  }
  if ('variants' in bp) {
    return bp.restoreAmount ? `+${bp.restoreAmount} · стата на выбор` : `${bp.variants.map((v) => v.label.toLowerCase()).join(', ')} — на выбор`;
  }
  return itemSummary(getItem(bp.itemId));
}

export interface StatRow {
  label: string;
  value: string;
  color?: string;
}

/** Что делает эффект — по частям: урон, распространение, ослабление, что снимает. */
export function effectParts(id: EffectId): string[] {
  const e = EFFECTS[id];
  const parts: string[] = [];
  if (e.damagePerTick) parts.push(`${e.damagePerTick} урона за ход, ${turns(e.duration)}`);
  else if (e.kind !== 'Shield') parts.push(turns(e.duration));
  if (e.statMultiplier !== undefined) parts.push(`стата отравленного куба снижена на ${Math.round((1 - e.statMultiplier) * 100)}%`);
  if (e.durabilityCap !== undefined) parts.push(`прочность куба снижается до ${e.durabilityCap}`);
  if (e.damageOnExpire) parts.push(`${e.damageOnExpire} урона при оттаивании`);
  return parts;
}

/** Одна строка-описание эффекта: «Горение: 6 урона за ход, 3 хода; …». */
export const effectDescription = (id: EffectId) => `${EFFECTS[id].name}: ${effectParts(id).join('; ')}.`;

/** Строки тултипа по эффекту: название — урон и длительность, дальше — по одному свойству. */
function effectRows(id: EffectId): StatRow[] {
  const e = EFFECTS[id];
  const { damagePerTick, duration } = e;
  const rows: StatRow[] = [{ label: e.name, value: damagePerTick ? `${damagePerTick}/ход × ${turns(duration)}` : turns(duration), color: '#c0281e' }];
  if (e.statMultiplier !== undefined) rows.push({ label: 'Стата куба', value: `−${Math.round((1 - e.statMultiplier) * 100)}%` });
  if (e.durabilityCap !== undefined) rows.push({ label: 'Прочность куба', value: `до ${e.durabilityCap}` });
  if (e.damageOnExpire) rows.push({ label: 'Урон при оттаивании', value: String(e.damageOnExpire) });
  return rows;
}

/** Описание предмета для подсказок и карточки: у камня — что делает эффект, у остального — из конфига. */
export function itemDescription(item: Item): string {
  if (item.kind === 'gem') return `Вставляется в оружие — удар накладывает эффект на куб цели. ${item.effects.map(effectDescription).join(' ')}`;
  return item.description;
}

/** Строки «метка — значение» для тултипа «Статы слота». */
export function itemRows(item: Item, artifactSettings?: ArtifactSettings): StatRow[] {
  switch (item.kind) {
    case 'artifact': {
      const effect = item.artifact;
      if (!effect) return [];
      const rows: StatRow[] = [{ label: 'Уровень', value: `${Math.min(item.itemLevel, MAX_ARTIFACT_LEVEL)} / ${MAX_ARTIFACT_LEVEL}` }];
      if (artifactSettings) {
        const { trigger, stat } = artifactSettings;
        rows.push({ label: 'Триггер', value: `${ARTIFACT_TRIGGER_LABEL[trigger]} ${STAT_LABEL_GEN[stat]}` });
      }
      rows.push({ label: 'Мана', value: artifactManaLabel(artifactSettings) });
      if (effect.kind === 'inflict') {
        return [
          ...rows,
          { label: 'Радиус зоны', value: String(artifactRadius(item.itemLevel)) },
          { label: 'Лимит целей', value: `До ${artifactTargetLimit(item.itemLevel)} кубов` },
          ...effectRows(effect.element),
        ];
      }
      rows.push({ label: 'Заряды', value: String(artifactCharges(effect.kind, item.itemLevel)) });
      if (effect.kind === 'damageBoost') rows.push({ label: 'Урон оружия', value: `×${effect.multiplier}` });
      if (effect.kind === 'reflect') rows.push(
        { label: 'Перенаправляет', value: `${Math.round(effect.fraction * 100)}% урона` },
        { label: 'Получает', value: `${Math.round((1 - effect.fraction) * 100)}% урона` },
      );
      if (effect.kind === 'lifesteal') rows.push({ label: 'Лечит на', value: `${Math.round(effect.fraction * 100)}% урона атаки` });
      return rows;
    }
    case 'weapon': {
      const a = equipmentAbility(item);
      const lvl = Math.min(item.itemLevel, COMBAT.weaponLevels.max);
      const rows: StatRow[] = [{ label: 'Уровень', value: `${lvl} / ${COMBAT.weaponLevels.max}` }];
      const perk = weaponPerk(item);
      const properties = perkDescription(perk, a.damage);
      if (properties) rows.push({ label: 'Свойства', value: properties });
      rows.push({ label: 'Ячейки камней', value: `${item.gemSlots} / ${COMBAT.gemCells.max}` });
      // урон и число ударов — с учётом свойства уровня, как в бою
      const strike = weaponStrike(item);
      if (a.damage > 0 && a.type !== 'ApplyEffect') rows.push({ label: 'Урон', value: `${round1(a.damage * strike.multiplier)}${strike.hits > 1 ? ` × ${strike.hits} удара за ход` : ''}`, color: '#c0281e' });
      rows.push({ label: 'Удар', value: `${PATTERN_LABEL[item.pattern ?? 'carry']}: ${patternDescription(item.pattern ?? 'carry', perk)}` });
      rows.push({ label: 'Кулдаун', value: turns(Math.max(1, a.cooldown)) });
      if (a.staminaCost) rows.push({ label: 'Выносливость', value: String(a.staminaCost) });
      if (a.manaCost) rows.push({ label: 'Мана', value: String(a.manaCost) });
      rows.push({ label: 'Скейлится от', value: STAT_LABEL_GEN[item.scalingStat] });
      if (item.minStatRequired) rows.push({ label: 'Нужно', value: `${item.minStatRequired} ${STAT_LABEL_GEN[item.scalingStat]}` });
      for (const e of a.effects) rows.push(...(e === 'shield' ? [{ label: 'Эффект', value: EFFECTS[e].name }] : effectRows(e)));
      return rows;
    }
    case 'gem':
      return item.effects.flatMap((id) => effectRows(id));
    case 'bag':
      return [{ label: 'Слотов', value: String(item.capacity) }];
    case 'potion':
      return [
        { label: 'Чинит', value: `${item.restoreAmount} ${STAT_LABEL_GEN[item.restoreStat]}` },
        { label: 'Стак', value: `до ${item.maxStack}` },
      ];
    case 'resource':
      return [{ label: 'Стопка', value: `до ${item.maxStack}` }];
  }
}

/** Что делает выбранный вариант: камень со стихией или флакон со статой. */
export function variantDescription(v: BlueprintVariant): string {
  const item = getItem(v.itemId);
  if (item.kind === 'gem') return itemDescription(item);
  if (item.kind === 'potion') {
    return `Встроенное зелье персонажа. Один заряд чинит ${item.restoreAmount} разбит${item.restoreAmount === 1 ? 'ый куб' : item.restoreAmount === 5 ? 'ых кубов' : 'ых куба'} ${STAT_LABEL_GEN[item.restoreStat]}. Заряды восстанавливаются при возвращении с арены в лобби.`;
  }
  return item.description;
}

/** Название схемы удара оружия (battle-rework, этап 4). */
export const PATTERN_LABEL: Record<WeaponPattern, string> = {
  carry: 'Сквозной',
  precise: 'Точный',
  cleave: 'Рубящий',
  pierce: 'Колющий',
  split: 'Раскалывающий',
  sweep: 'Размашистый',
  crush: 'Дробящий',
};

/** Куда идёт урон сверх прочности куба — одной строкой для подсказки. */
export function patternDescription(p: WeaponPattern, perk: WeaponPerk = {}): string {
  switch (p) {
    case 'precise':
    case 'pierce': {
      const depth = chainDepth(p, perk);
      const behind = depth === Infinity ? 'до конца столбика' : `до ${depth} кл. за целью`;
      const reach = p === 'pierce' ? `минует до ${bypassFor(p)} кубов перед целью; ` : '';
      return `${reach}остаток идёт вглубь, ${behind}`;
    }
    case 'cleave':
      return `по ${perk.radius ?? 1} кл. влево и вправо от цели`;
    case 'split':
    case 'sweep': {
      const line = p === 'split' ? 'по одной клетке вверх и вниз' : 'по одной клетке влево и вправо';
      return perk.behind ? `${line}; позади ещё ${perk.behind} ряда по 3 куба` : line;
    }
    case 'crush':
      return `крест радиусом ${perk.radius ?? 1} кл.${perk.behind ? '; ещё куб прямо позади' : ''}`;
    default:
      return 'остаток — в следующий куб по фокусу атаки';
  }
}

/** Свойства уровня оружия одной строкой: «броня не действует, пробивает на 1 клетку вглубь». */
export function perkDescription(perk: WeaponPerk, baseDamage: number): string {
  const parts: string[] = [];
  if (perk.armorIgnore !== undefined) parts.push(perk.armorIgnore >= 1 ? 'броня не действует' : `броня действует на ${Math.round((1 - perk.armorIgnore) * 100)}%`);
  if (perk.critMultiplier) parts.push(`крит ×${perk.critMultiplier}`);
  if (perk.hits) parts.push(`${perk.hits} удара за ход`);
  if (perk.damageMultiplier !== undefined) parts.push(`базовый урон удара ${round1(baseDamage * perk.damageMultiplier)}`);
  if (perk.stun) parts.push(`оглушение ${Math.round(perk.stun * 100)}%`);
  return parts.join(', ');
}

/** Схема и свойства оружия на выбранном уровне. */
export function weaponPerkText(itemId: string, pattern: WeaponPattern, level: number): string {
  const p = weaponPerk({ id: itemId, itemLevel: level });
  const item = getItem(itemId);
  const extra = item.kind === 'weapon' ? perkDescription({ armorIgnore: pattern === 'precise' ? COMBAT.patterns.precise.armorIgnore : undefined, ...p }, item.ability.damage) : '';
  return [patternDescription(pattern, p), extra].filter(Boolean).join('; ');
}

/** «Ловкость отключена», «Интеллект отключён» — стата перешла порог в бою. */
export const statDisabledTitle = (s: Stat) => `${STAT_LABEL[s]} ${s === 'Intelligence' ? 'отключён' : 'отключена'}`;

/** Что теряет боец, когда стата отключена порогом (config/combat.json → statThresholds). */
export function disabledEffect(s: Stat): string {
  const t = COMBAT.statThresholds;
  switch (s) {
    case 'Strength':
      return `силовое оружие бьёт ×${t.strengthWeaponMultiplier}`;
    case 'Dexterity':
      return 'уворота нет';
    case 'Luck':
      return 'крита нет';
    case 'Stamina':
      return `выносливость восстанавливается только ${t.staminaRegen} за ход`;
    case 'Intelligence':
      return 'артефакты не работают';
    default:
      return 'без эффекта';
  }
}

/** Короткие подписи стат для плашек приоритета атаки (BlockTypeLabel). */
export const STAT_SHORT: Record<Stat, string> = {
  Armor: 'БРН',
  Strength: 'СИЛ',
  Dexterity: 'ЛВК',
  Intelligence: 'ИНТ',
  Stamina: 'ВЫН',
  Luck: 'УДЧ',
};
