import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { FutCard } from '../src/components/FutCard';
import { CardHoverTooltip } from '../src/components/CardHoverTooltip';
import { TacticalPitch } from '../src/components/TacticalPitch';
import { EventTape } from '../src/components/EventTape';

function readText(relPath: string): string {
  return fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');
}

describe('Производительность hover на картах и GPU-композитинг (60+ FPS)', () => {
  it('мемоизирует FutCard, CardHoverTooltip, TacticalPitch и EventTape через React.memo', () => {
    const reactMemoSymbol = Symbol.for('react.memo');
    expect((FutCard as unknown as { $$typeof?: symbol }).$$typeof).toBe(reactMemoSymbol);
    expect((CardHoverTooltip as unknown as { $$typeof?: symbol }).$$typeof).toBe(reactMemoSymbol);
    expect((TacticalPitch as unknown as { $$typeof?: symbol }).$$typeof).toBe(reactMemoSymbol);
    expect((EventTape as unknown as { $$typeof?: symbol }).$$typeof).toBe(reactMemoSymbol);
  });

  it('DraftStage не вызывает setState на onMouseMove / hover родителя и изолирует сетку 30 карт', () => {
    const draftStageSrc = readText('src/components/DraftStage.tsx');
    expect(draftStageSrc).not.toMatch(/setHoverAnchor\s*\(/);
    expect(draftStageSrc).not.toMatch(/onMouseMove=/);
    expect(draftStageSrc).toContain('const DraftBoardShowcase = memo(');
    expect(draftStageSrc).toContain('const DraftHoverTooltipLayer = memo(');
    expect(draftStageSrc).toContain('createDraftHoverStore');

    const tooltipSrc = readText('src/components/CardHoverTooltip.tsx');
    expect(tooltipSrc).toContain('requestAnimationFrame');
    expect(tooltipSrc).toContain('translate3d(');
    expect(tooltipSrc).not.toContain('backdrop-blur');
  });

  it('CSS карточек и доски не содержит тяжёлых drop-shadow, backdrop-filter, transition: all и постоянного will-change на всех картах', () => {
    const futCardCss = readText('src/components/FutCard.css');
    expect(futCardCss).not.toMatch(/filter:\s*drop-shadow/i);
    expect(futCardCss).not.toMatch(/backdrop-filter:/i);
    expect(futCardCss).not.toMatch(/transition:[^;]*\b(all|filter|box-shadow)\b/i);
    expect(futCardCss).toContain('contain: layout style paint;');
    expect(futCardCss).toContain('.fc-card--interactive::after');
    expect(futCardCss).toContain('.fc-card--interactive:hover');

    const futCardTsx = readText('src/components/FutCard.tsx');
    expect(futCardTsx).not.toContain('drop-shadow-[');
    expect(futCardTsx).toContain('decoding="async"');
    expect(futCardTsx).toContain('draggable={false}');

    const draftStageCss = readText('src/components/DraftStage.css');
    expect(draftStageCss).not.toMatch(/backdrop-filter:/i);
    expect(draftStageCss).not.toMatch(/transition:[^;]*\b(all|filter|box-shadow)\b/i);
    expect(draftStageCss).toContain('translate3d(');

    const draftSummaryCss = readText('src/components/DraftSummary.css');
    expect(draftSummaryCss).not.toMatch(/backdrop-filter:/i);
    expect(draftSummaryCss).not.toMatch(/filter:\s*drop-shadow/i);
    expect(draftSummaryCss).not.toMatch(/\.summary-pitch-slot\s*\{[^}]*will-change:\s*transform/s);
    expect(draftSummaryCss).toMatch(/\.summary-pitch-slot--filled:hover\s*\{[^}]*will-change:\s*transform/s);
  });
});
