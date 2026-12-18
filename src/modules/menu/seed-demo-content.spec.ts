/**
 * Round-14 seed richness guard: the demo catalogue must stay full
 * (24+ dishes across sections, modifiers, allergens) and keep every
 * pre-round-14 slug/id so re-seeding an older DB converges instead
 * of duplicating. Pure-data assertions; DB counts are verified by
 * seeding a scratch database (see seed log line).
 */
import {
  SEED_CAREERS,
  SEED_DISHES,
  SEED_EVENTS,
  SEED_FAQS,
  SEED_GALLERY,
  SEED_MENU_SECTIONS,
  SEED_SUPPLIERS,
  SEED_TEAM,
  SEED_TIMELINE,
} from '../../../prisma/seed-demo-content';

describe('seed demo content catalogue', () => {
  it('seeds 24+ dishes spread across every menu section', () => {
    expect(SEED_DISHES.length).toBeGreaterThanOrEqual(24);
    const perSection = new Map<string, number>();
    for (const d of SEED_DISHES) {
      perSection.set(d.section, (perSection.get(d.section) ?? 0) + 1);
    }
    for (const section of SEED_MENU_SECTIONS) {
      expect(perSection.get(section.slug) ?? 0).toBeGreaterThanOrEqual(4);
    }
    // No dish points at a section the seed does not create.
    const sectionSlugs = new Set<string>(SEED_MENU_SECTIONS.map((s) => s.slug));
    for (const d of SEED_DISHES) expect(sectionSlugs.has(d.section)).toBe(true);
  });

  it('keeps dish slugs unique and prices/descriptions realistic', () => {
    expect(new Set(SEED_DISHES.map((d) => d.slug)).size).toBe(SEED_DISHES.length);
    for (const d of SEED_DISHES) {
      expect(d.priceCents).toBeGreaterThanOrEqual(500);
      expect(d.priceCents).toBeLessThanOrEqual(6000);
      expect(d.description).toMatch(/^Sample (dish|drink):/);
      expect(d.ingredients.length).toBeGreaterThan(10);
      expect(d.prepMinutes).toBeGreaterThan(0);
      expect(d.image).toMatch(/^\/images\/.+\.webp$/);
    }
    // Mostly live, with a sold-out example for the 86-board demo.
    expect(SEED_DISHES.filter((d) => (d.status ?? 'LIVE') === 'LIVE').length)
      .toBeGreaterThanOrEqual(24);
    expect(SEED_DISHES.some((d) => d.status === 'SOLD_OUT')).toBe(true);
    expect(SEED_DISHES.filter((d) => d.signature).length).toBeGreaterThanOrEqual(3);
  });

  it('covers every dietary tag and allergen code', () => {
    for (const code of ['VEGETARIAN', 'VEGAN', 'GLUTEN_FREE', 'SPICY']) {
      expect(
        SEED_DISHES.filter((d) => d.dietary.includes(code as never)).length,
      ).toBeGreaterThanOrEqual(3);
    }
    for (const code of ['NUTS', 'DAIRY', 'GLUTEN', 'SHELLFISH', 'EGG', 'SOY']) {
      expect(
        SEED_DISHES.filter((d) => d.allergens.includes(code as never)).length,
      ).toBeGreaterThanOrEqual(2);
    }
    // Vegan dishes never claim dairy/egg/shellfish.
    for (const d of SEED_DISHES.filter((x) => x.dietary.includes('VEGAN'))) {
      expect(d.allergens).not.toContain('DAIRY');
      expect(d.allergens).not.toContain('EGG');
      expect(d.allergens).not.toContain('SHELLFISH');
    }
  });

  it('has rich, internally consistent modifiers and variants', () => {
    const groups = SEED_DISHES.flatMap((d) =>
      (d.modifiers ?? []).map((g) => ({ dish: d, group: g })),
    );
    expect(groups.length).toBeGreaterThanOrEqual(12);
    expect(groups.reduce((n, g) => n + g.group.options.length, 0))
      .toBeGreaterThanOrEqual(35);
    const groupIds = groups.map(
      ({ dish, group }) => group.id ?? `seed-mod-${dish.slug}-${group.key}`,
    );
    expect(new Set(groupIds).size).toBe(groupIds.length);
    for (const { group } of groups) {
      const min = group.minSelect ?? 0;
      const max = group.maxSelect ?? 1;
      expect(min).toBeLessThanOrEqual(max);
      expect(max).toBeLessThanOrEqual(group.options.length);
      if (group.isRequired) expect(min).toBeGreaterThanOrEqual(1);
      for (const o of group.options) {
        expect(o.priceDeltaCents ?? 0).toBeGreaterThanOrEqual(0);
      }
    }
    const variants = SEED_DISHES.flatMap((d) => d.variants ?? []);
    expect(variants.length).toBeGreaterThanOrEqual(6);
    for (const d of SEED_DISHES.filter((x) => x.variants?.length)) {
      expect(d.variants?.filter((v) => v.isDefault).length).toBe(1);
    }
  });

  it('preserves pre-round-14 slugs and row ids (idempotent convergence)', () => {
    const slugs = SEED_DISHES.map((d) => d.slug);
    for (const legacy of [
      'charred-leeks', 'cedar-salmon', 'ember-steak',
      'mushroom-risotto', 'short-rib', 'burnt-honey-tart',
    ]) {
      expect(slugs).toContain(legacy);
    }
    const steak = SEED_DISHES.find((d) => d.slug === 'ember-steak');
    expect(steak?.modifiers?.map((g) => g.id)).toContain('seed-mod-spice-ember-steak');
    expect(steak?.variants?.map((v) => v.id)).toEqual([
      'seed-variant-steak-regular', 'seed-variant-steak-large',
    ]);
    expect(SEED_GALLERY.map((g) => g.id)).toContain('seed-gallery-hero');
    expect(SEED_FAQS.map((f) => f.id)).toContain('seed-faq-booking');
    expect(SEED_TEAM.map((t) => t.id)).toContain('seed-team-chef');
    expect(SEED_TIMELINE.map((t) => t.id)).toContain('seed-timeline-1');
    const free = SEED_EVENTS.find((e) => e.slug === 'sample-community-rsvp');
    expect(free?.tiers[0]?.id).toBe('seed-tier-sample-community-rsvp');
  });

  it('fills gallery, story, faqs, careers and events for the frontend demo', () => {
    expect(SEED_GALLERY.length).toBeGreaterThanOrEqual(12);
    for (const cat of ['FOOD', 'ROOM', 'BAR', 'EVENTS']) {
      expect(SEED_GALLERY.filter((g) => g.category === cat).length)
        .toBeGreaterThanOrEqual(2);
    }
    expect(new Set(SEED_GALLERY.map((g) => g.id)).size).toBe(SEED_GALLERY.length);

    expect(SEED_TEAM.length).toBeGreaterThanOrEqual(6);
    expect(SEED_TIMELINE.length).toBeGreaterThanOrEqual(5);
    expect(SEED_SUPPLIERS.length).toBeGreaterThanOrEqual(4);
    // Placeholder honesty: no invented real people/businesses.
    for (const t of SEED_TEAM) expect(t.name).toMatch(/^Sample /);
    for (const s of SEED_SUPPLIERS) expect(s.name).toMatch(/^Sample /);

    expect(SEED_FAQS.length).toBeGreaterThanOrEqual(12);
    expect(new Set(SEED_FAQS.map((f) => f.id)).size).toBe(SEED_FAQS.length);
    expect(SEED_CAREERS.length).toBeGreaterThanOrEqual(5);

    expect(SEED_EVENTS.length).toBeGreaterThanOrEqual(6);
    expect(new Set(SEED_EVENTS.map((e) => e.slug)).size).toBe(SEED_EVENTS.length);
    for (const e of SEED_EVENTS) {
      expect(e.daysFromNow).toBeGreaterThan(0);
      expect(e.capacity).toBeGreaterThan(0);
      expect(e.tiers.length).toBeGreaterThanOrEqual(1);
      expect(e.title).toMatch(/^Sample:/);
      if (e.isFree) expect(e.tiers.every((t) => t.priceCents === 0)).toBe(true);
      else expect(e.tiers.every((t) => t.priceCents > 0)).toBe(true);
    }
    const categories = new Set(SEED_EVENTS.map((e) => e.category));
    expect(categories.size).toBeGreaterThanOrEqual(4);
  });
});
