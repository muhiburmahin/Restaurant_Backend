/**
 * Round-14 demo content catalogue — the guest-visible sample dataset
 * the seed installs so a fresh frontend demo looks like a real,
 * trading restaurant instead of a skeleton (menu was 6 dishes).
 *
 * Pure data, no Prisma import: prisma/seed.ts upserts it with
 * update:{} (idempotent, non-destructive — admin edits survive a
 * re-seed, and re-seeding an older database only ADDS the rows it
 * does not have yet). Every pre-round-14 slug/id is preserved
 * verbatim so existing databases converge instead of duplicating.
 *
 * Honesty rules kept from the original seed: sample copy is labelled
 * "Sample …", team/supplier names are placeholders (never invented
 * real people or businesses), press/legal stay placeholders, and
 * dish photos reuse the small licensed image pool shipped in
 * apps/web/public/images until real photography is supplied.
 */

export type SeedDietary = 'VEGETARIAN' | 'VEGAN' | 'GLUTEN_FREE' | 'SPICY';
export type SeedAllergen = 'NUTS' | 'DAIRY' | 'GLUTEN' | 'SHELLFISH' | 'EGG' | 'SOY';
export type SeedBadge = 'NEW' | 'POPULAR' | 'CHEFS_PICK' | 'SIGNATURE';

export interface SeedModifierOption {
  name: string;
  priceDeltaCents?: number;
}
export interface SeedModifierGroup {
  /** Stable key; group id is seed-mod-<dishSlug>-<key> unless id set. */
  key: string;
  /** Override only to preserve a pre-round-14 group id. */
  id?: string;
  name: string;
  isRequired?: boolean;
  minSelect?: number;
  maxSelect?: number;
  options: SeedModifierOption[];
}
export interface SeedVariant {
  key: string;
  /** Override only to preserve a pre-round-14 variant id. */
  id?: string;
  name: string;
  priceDeltaCents: number;
  isDefault?: boolean;
}
export interface SeedDish {
  slug: string;
  name: string;
  section: string;
  category: string;
  priceCents: number;
  image: string;
  description: string;
  ingredients: string;
  prepMinutes: number;
  dietary: SeedDietary[];
  allergens: SeedAllergen[];
  badges?: SeedBadge[];
  signature?: boolean;
  /** Legacy spiceLevels column mirror (quick-view selector). */
  spice?: boolean;
  status?: 'LIVE' | 'SOLD_OUT';
  dineInOnly?: boolean;
  modifiers?: SeedModifierGroup[];
  variants?: SeedVariant[];
}

const spiceGroup = (id?: string): SeedModifierGroup => ({
  key: 'spice',
  id,
  name: 'Spice level',
  isRequired: true,
  minSelect: 1,
  maxSelect: 1,
  options: [{ name: 'Mild' }, { name: 'Medium' }, { name: 'Hot' }],
});
const tempGroup = (): SeedModifierGroup => ({
  key: 'temperature',
  name: 'Cooking temperature',
  isRequired: true,
  minSelect: 1,
  maxSelect: 1,
  options: [
    { name: 'Rare' }, { name: 'Medium rare' }, { name: 'Medium' },
    { name: 'Medium well' }, { name: 'Well done' },
  ],
});

/**
 * 32 dishes: starters 7 · mains 9 · sides 5 · desserts 5 · drinks 6.
 * Grouped by section; the six original dishes stay first in their
 * section so sortOrder on an older database still reads sensibly.
 */
export const SEED_DISHES: SeedDish[] = [
  // ---------------------------------------------------------- starters
  { slug: 'charred-leeks', name: 'Charred Leeks, Romesco', section: 'starters', category: 'dinner', priceCents: 1600, image: '/images/dish-charred-leeks.webp', description: 'Sample dish: ember-charred leeks, romesco, almond.', ingredients: 'Leeks, roasted peppers, almonds, sherry vinegar, herbs', prepMinutes: 12, dietary: ['VEGAN', 'GLUTEN_FREE'], allergens: ['NUTS'], badges: ['POPULAR'] },
  { slug: 'whipped-ricotta', name: 'Whipped Ricotta, Hot Honey', section: 'starters', category: 'dinner', priceCents: 1500, image: '/images/gallery-plating.webp', description: 'Sample dish: whipped ricotta, hot honey, thyme, grilled sourdough.', ingredients: 'Ricotta, honey, chilli, thyme, sourdough', prepMinutes: 8, dietary: ['VEGETARIAN'], allergens: ['DAIRY', 'GLUTEN'], badges: ['POPULAR'],
    modifiers: [{ key: 'add-ons', name: 'Add-ons', maxSelect: 2, options: [{ name: 'Extra grilled sourdough', priceDeltaCents: 400 }, { name: 'Add prosciutto', priceDeltaCents: 600 }, { name: 'Extra hot honey', priceDeltaCents: 150 }] }] },
  { slug: 'burrata-heirloom-tomato', name: 'Burrata, Heirloom Tomato', section: 'starters', category: 'dinner', priceCents: 1800, image: '/images/gallery-plating.webp', description: 'Sample dish: creamy burrata, heirloom tomatoes, basil oil, aged balsamic.', ingredients: 'Burrata, heirloom tomato, basil, balsamic, sea salt', prepMinutes: 8, dietary: ['VEGETARIAN', 'GLUTEN_FREE'], allergens: ['DAIRY'], badges: ['NEW'] },
  { slug: 'roasted-beet-salad', name: 'Roasted Beet, Citrus, Pistachio', section: 'starters', category: 'dinner', priceCents: 1500, image: '/images/dish-charred-leeks.webp', description: 'Sample dish: oak-roasted beets, blood orange, pistachio, herb salad.', ingredients: 'Beetroot, blood orange, pistachio, soft herbs, citrus dressing', prepMinutes: 10, dietary: ['VEGAN', 'GLUTEN_FREE'], allergens: ['NUTS'] },
  { slug: 'crispy-oysters', name: 'Crispy Oysters, Chilli Aioli', section: 'starters', category: 'dinner', priceCents: 1900, image: '/images/gallery-plating.webp', description: 'Sample dish: crisp-fried oysters, chilli aioli, pickled celery, lemon.', ingredients: 'Oysters, crumb, egg, chilli aioli, celery, lemon', prepMinutes: 12, dietary: ['SPICY'], allergens: ['SHELLFISH', 'GLUTEN', 'EGG'], spice: true,
    modifiers: [spiceGroup()] },
  { slug: 'tuna-crudo', name: 'Yellowfin Tuna Crudo', section: 'starters', category: 'dinner', priceCents: 2100, image: '/images/dish-cedar-salmon.webp', description: 'Sample dish: yellowfin tuna, ponzu, avocado, cucumber, sesame crunch.', ingredients: 'Yellowfin tuna, ponzu, avocado, cucumber, sesame', prepMinutes: 10, dietary: ['GLUTEN_FREE'], allergens: ['SOY'], badges: ['CHEFS_PICK'] },
  { slug: 'roasted-squash-soup', name: 'Roasted Squash Soup', section: 'starters', category: 'dinner', priceCents: 1300, image: '/images/dish-mushroom-risotto.webp', description: 'Sample dish: ember-roasted squash, sage, toasted seeds, brown-butter crumb (vegan on request).', ingredients: 'Squash, sage, onion, vegetable stock, toasted seeds', prepMinutes: 8, dietary: ['VEGAN', 'GLUTEN_FREE'], allergens: [],
    variants: [
      { key: 'cup', name: 'Cup', priceDeltaCents: 0, isDefault: true },
      { key: 'bowl', name: 'Bowl', priceDeltaCents: 500 },
    ] },
  // ------------------------------------------------------------- mains
  { slug: 'cedar-salmon', name: 'Cedar-Plank Salmon', section: 'mains', category: 'dinner', priceCents: 3400, image: '/images/dish-cedar-salmon.webp', description: 'Sample dish: cedar-smoked salmon, fennel, citrus beurre.', ingredients: 'Salmon, fennel, citrus, butter, herbs', prepMinutes: 20, dietary: ['GLUTEN_FREE'], allergens: ['DAIRY'], badges: ['SIGNATURE', 'POPULAR'], signature: true,
    modifiers: [{ key: 'add-ons', name: 'Add-ons', maxSelect: 2, options: [{ name: 'Extra fennel salad', priceDeltaCents: 500 }, { name: 'Charred lemon & herb butter', priceDeltaCents: 300 }] }],
    variants: [
      { key: 'regular', name: 'Regular (6 oz)', priceDeltaCents: 0, isDefault: true },
      { key: 'large', name: 'Large (9 oz)', priceDeltaCents: 900 },
    ] },
  { slug: 'ember-steak', name: 'Ember Steak, Bone-Marrow Butter', section: 'mains', category: 'dinner', priceCents: 4800, image: '/images/dish-ember-steak.webp', description: 'Sample dish: dry-aged steak finished over oak embers.', ingredients: 'Dry-aged beef, bone-marrow butter, smoked salt, watercress', prepMinutes: 25, dietary: ['GLUTEN_FREE'], allergens: ['DAIRY'], badges: ['CHEFS_PICK', 'SIGNATURE'], signature: true, spice: true,
    modifiers: [tempGroup(), spiceGroup('seed-mod-spice-ember-steak')],
    variants: [
      { key: 'regular', id: 'seed-variant-steak-regular', name: 'Regular (10 oz)', priceDeltaCents: 0, isDefault: true },
      { key: 'large', id: 'seed-variant-steak-large', name: 'Large (16 oz)', priceDeltaCents: 1600 },
    ] },
  { slug: 'mushroom-risotto', name: 'Wild Mushroom Risotto', section: 'mains', category: 'dinner', priceCents: 2700, image: '/images/dish-mushroom-risotto.webp', description: 'Sample dish: carnaroli rice, roasted mushrooms, parmesan.', ingredients: 'Carnaroli rice, wild mushrooms, parmesan, thyme, stock', prepMinutes: 22, dietary: ['VEGETARIAN'], allergens: ['DAIRY'],
    modifiers: [{ key: 'add-ons', name: 'Add-ons', maxSelect: 3, options: [{ name: 'Shaved truffle', priceDeltaCents: 1200 }, { name: 'Crispy fried egg', priceDeltaCents: 300 }, { name: 'Extra parmesan', priceDeltaCents: 250 }] }] },
  { slug: 'short-rib', name: '12-Hour Short Rib', section: 'mains', category: 'dinner', priceCents: 3900, image: '/images/dish-short-rib.webp', description: 'Sample dish: slow-braised short rib, glazed carrots.', ingredients: 'Beef short rib, soy glaze, carrots, gremolata', prepMinutes: 20, dietary: [], allergens: ['SOY'], badges: ['POPULAR'] },
  { slug: 'herb-roast-chicken', name: 'Herb-Roast Half Chicken', section: 'mains', category: 'dinner', priceCents: 3200, image: '/images/dish-short-rib.webp', description: 'Sample dish: brined half chicken, pan jus, charred spring onions, lemon.', ingredients: 'Chicken, herbs, lemon, spring onion, butter', prepMinutes: 28, dietary: ['GLUTEN_FREE'], allergens: ['DAIRY'], badges: ['POPULAR'],
    modifiers: [{ key: 'sauce', name: 'Sauce', isRequired: true, minSelect: 1, maxSelect: 1, options: [{ name: 'Pan jus' }, { name: 'Garlic-herb butter' }, { name: 'Chimichurri' }] }] },
  { slug: 'duck-breast', name: 'Duck Breast, Cherry Gastrique', section: 'mains', category: 'dinner', priceCents: 3800, image: '/images/dish-ember-steak.webp', description: 'Sample dish: crisp-skinned duck, cherry gastrique, parsnip purée, thyme.', ingredients: 'Duck breast, cherries, parsnip, thyme, soy', prepMinutes: 24, dietary: ['GLUTEN_FREE'], allergens: ['SOY'], status: 'SOLD_OUT',
    modifiers: [tempGroup()] },
  { slug: 'lamb-chops', name: 'Oak-Grilled Lamb Chops', section: 'mains', category: 'dinner', priceCents: 4400, image: '/images/dish-ember-steak.webp', description: 'Sample dish: lamb chops over oak, mint yoghurt, smoked aubergine, pine nuts.', ingredients: 'Lamb, mint, yoghurt, aubergine, pine nuts', prepMinutes: 22, dietary: ['GLUTEN_FREE'], allergens: ['DAIRY', 'NUTS'], badges: ['CHEFS_PICK'],
    modifiers: [tempGroup()] },
  { slug: 'cauliflower-steak', name: 'Ember Cauliflower Steak, Harissa', section: 'mains', category: 'dinner', priceCents: 2600, image: '/images/dish-charred-leeks.webp', description: 'Sample dish: whole-roasted cauliflower steak, harissa, romesco, herb salad.', ingredients: 'Cauliflower, harissa, almonds, roasted peppers, herbs', prepMinutes: 20, dietary: ['VEGAN', 'GLUTEN_FREE', 'SPICY'], allergens: ['NUTS'], badges: ['NEW'], spice: true,
    modifiers: [spiceGroup()] },
  { slug: 'shrimp-linguine', name: 'Garlic Shrimp Linguine', section: 'mains', category: 'dinner', priceCents: 3100, image: '/images/dish-mushroom-risotto.webp', description: 'Sample dish: linguine, garlic shrimp, Calabrian chilli, lemon, parsley crumb.', ingredients: 'Linguine, shrimp, garlic, chilli, lemon, butter', prepMinutes: 16, dietary: ['SPICY'], allergens: ['SHELLFISH', 'DAIRY', 'GLUTEN'], spice: true,
    modifiers: [spiceGroup(), { key: 'add-ons', name: 'Add-ons', maxSelect: 2, options: [{ name: 'Extra shrimp (4)', priceDeltaCents: 800 }, { name: 'Grilled sourdough', priceDeltaCents: 400 }] }] },
  // ------------------------------------------------------------- sides
  { slug: 'ember-potatoes', name: 'Crispy Ember Potatoes', section: 'sides', category: 'sides', priceCents: 1100, image: '/images/dish-mushroom-risotto.webp', description: 'Sample dish: crushed potatoes crisped in the hearth, smoked salt, herbs.', ingredients: 'Potatoes, olive oil, smoked salt, rosemary', prepMinutes: 12, dietary: ['VEGAN', 'GLUTEN_FREE'], allergens: [], badges: ['POPULAR'],
    modifiers: [{ key: 'dip', name: 'Dip', maxSelect: 1, options: [{ name: 'No dip' }, { name: 'Garlic aioli', priceDeltaCents: 200 }, { name: 'Chimichurri', priceDeltaCents: 200 }] }] },
  { slug: 'charred-broccolini', name: 'Charred Broccolini, Chilli Crunch', section: 'sides', category: 'sides', priceCents: 1200, image: '/images/dish-charred-leeks.webp', description: 'Sample dish: charred broccolini, chilli crunch, lemon, toasted garlic.', ingredients: 'Broccolini, chilli, garlic, lemon, olive oil', prepMinutes: 10, dietary: ['VEGAN', 'GLUTEN_FREE', 'SPICY'], allergens: [], spice: true },
  { slug: 'honey-glazed-carrots', name: 'Honey-Glazed Carrots, Dukkah', section: 'sides', category: 'sides', priceCents: 1100, image: '/images/dish-short-rib.webp', description: 'Sample dish: heirloom carrots, honey glaze, dukkah, whipped feta.', ingredients: 'Carrots, honey, hazelnuts, feta, herbs', prepMinutes: 12, dietary: ['VEGETARIAN', 'GLUTEN_FREE'], allergens: ['DAIRY', 'NUTS'] },
  { slug: 'creamed-greens', name: 'Creamed Greens, Nutmeg', section: 'sides', category: 'sides', priceCents: 1000, image: '/images/dish-mushroom-risotto.webp', description: 'Sample dish: wilted greens folded through nutmeg cream, lemon zest.', ingredients: 'Seasonal greens, cream, nutmeg, lemon', prepMinutes: 10, dietary: ['VEGETARIAN', 'GLUTEN_FREE'], allergens: ['DAIRY'] },
  { slug: 'oak-fired-flatbread', name: 'Oak-Fired Flatbread', section: 'sides', category: 'sides', priceCents: 900, image: '/images/gallery-plating.webp', description: 'Sample dish: blistered flatbread, garlic butter, sea salt, herbs.', ingredients: 'Flatbread, garlic butter, sea salt, parsley', prepMinutes: 8, dietary: ['VEGETARIAN'], allergens: ['GLUTEN', 'DAIRY'],
    modifiers: [{ key: 'add-ons', name: 'Add-ons', maxSelect: 2, options: [{ name: 'Add whipped ricotta', priceDeltaCents: 400 }, { name: 'Add hot honey', priceDeltaCents: 150 }] }] },
  // ---------------------------------------------------------- desserts
  { slug: 'burnt-honey-tart', name: 'Burnt Honey Tart', section: 'desserts', category: 'desserts', priceCents: 1400, image: '/images/dish-burnt-honey-tart.webp', description: 'Sample dish: burnt honey custard, bee pollen, crème fraîche.', ingredients: 'Honey custard, pastry, bee pollen, crème fraîche', prepMinutes: 8, dietary: ['VEGETARIAN'], allergens: ['DAIRY', 'EGG', 'GLUTEN'], badges: ['NEW'] },
  { slug: 'dark-chocolate-budino', name: 'Dark Chocolate Budino', section: 'desserts', category: 'desserts', priceCents: 1400, image: '/images/dish-burnt-honey-tart.webp', description: 'Sample dish: silky dark chocolate budino, olive oil, sea salt, whipped cream.', ingredients: 'Dark chocolate, cream, egg, olive oil, sea salt', prepMinutes: 8, dietary: ['VEGETARIAN', 'GLUTEN_FREE'], allergens: ['DAIRY', 'EGG'], badges: ['POPULAR'],
    modifiers: [{ key: 'add-ons', name: 'Add-ons', maxSelect: 2, options: [{ name: 'Vanilla bean scoop', priceDeltaCents: 400 }, { name: 'Espresso shot on the side', priceDeltaCents: 350 }] }] },
  { slug: 'olive-oil-cake', name: 'Olive Oil Cake, Citrus', section: 'desserts', category: 'desserts', priceCents: 1300, image: '/images/dish-burnt-honey-tart.webp', description: 'Sample dish: olive oil cake, macerated citrus, mascarpone, pistachio.', ingredients: 'Olive oil cake, citrus, mascarpone, pistachio, egg', prepMinutes: 8, dietary: ['VEGETARIAN'], allergens: ['DAIRY', 'EGG', 'GLUTEN', 'NUTS'] },
  { slug: 'seasonal-sorbet', name: 'Seasonal Sorbet Trio', section: 'desserts', category: 'desserts', priceCents: 1100, image: '/images/dish-burnt-honey-tart.webp', description: 'Sample dish: three rotating seasonal sorbets, herb sugar, citrus crisp.', ingredients: 'Seasonal fruit, citrus, herbs, sugar', prepMinutes: 6, dietary: ['VEGAN', 'GLUTEN_FREE'], allergens: [], badges: ['NEW'],
    modifiers: [{ key: 'flavour', name: 'Flavours', isRequired: true, minSelect: 1, maxSelect: 3, options: [{ name: 'Blood orange' }, { name: 'Mango' }, { name: 'Raspberry' }, { name: "Chef's choice" }] }] },
  { slug: 'basque-cheesecake', name: 'Basque Cheesecake', section: 'desserts', category: 'desserts', priceCents: 1500, image: '/images/dish-burnt-honey-tart.webp', description: 'Sample dish: caramelised Basque cheesecake, roasted plums, bay leaf cream.', ingredients: 'Cream cheese, egg, cream, plums, bay leaf', prepMinutes: 8, dietary: ['VEGETARIAN', 'GLUTEN_FREE'], allergens: ['DAIRY', 'EGG'], badges: ['CHEFS_PICK'] },
  // ------------------------------------------------------------ drinks
  { slug: 'smoked-old-fashioned', name: 'Smoked Oak Old Fashioned', section: 'drinks', category: 'drinks', priceCents: 1800, image: '/images/gallery-bar.webp', description: 'Sample drink: bourbon, demerara, bitters, finished with oak smoke at the table.', ingredients: 'Bourbon, demerara, aromatic bitters, orange oils', prepMinutes: 6, dietary: [], allergens: [], badges: ['SIGNATURE'], signature: true, dineInOnly: true,
    modifiers: [{ key: 'serve', name: 'Serve', isRequired: true, minSelect: 1, maxSelect: 1, options: [{ name: 'Over a large cube' }, { name: 'Neat' }, { name: 'Lightly sweet' }] }] },
  { slug: 'ember-spritz', name: 'Ember Spritz', section: 'drinks', category: 'drinks', priceCents: 1600, image: '/images/gallery-bar.webp', description: 'Sample drink: bitter aperitivo, blood orange, prosecco, charred rosemary.', ingredients: 'Aperitivo, blood orange, prosecco, rosemary', prepMinutes: 5, dietary: [], allergens: [], badges: ['NEW'], dineInOnly: true },
  { slug: 'sparkling-wine-glass', name: 'Sparkling Wine, By the Glass', section: 'drinks', category: 'drinks', priceCents: 1700, image: '/images/gallery-bar.webp', description: 'Sample drink: rotating grower sparkling wine poured by the glass.', ingredients: 'Sparkling wine (rotating selection)', prepMinutes: 4, dietary: [], allergens: [], dineInOnly: true },
  { slug: 'garden-cooler', name: 'Garden Cooler (Zero Proof)', section: 'drinks', category: 'drinks', priceCents: 1000, image: '/images/gallery-bar.webp', description: 'Sample drink: cucumber, mint, elderflower, lime, soda — zero proof.', ingredients: 'Cucumber, mint, elderflower, lime, soda', prepMinutes: 5, dietary: ['VEGAN', 'GLUTEN_FREE'], allergens: [], badges: ['POPULAR'] },
  { slug: 'house-lemonade', name: 'Charred Lemon Lemonade', section: 'drinks', category: 'drinks', priceCents: 800, image: '/images/gallery-bar.webp', description: 'Sample drink: charred-lemon lemonade, lightly sparkling, fresh mint.', ingredients: 'Charred lemon, sugar, sparkling water, mint', prepMinutes: 4, dietary: ['VEGAN', 'GLUTEN_FREE'], allergens: [],
    variants: [
      { key: 'regular', name: 'Regular (12 oz)', priceDeltaCents: 0, isDefault: true },
      { key: 'large', name: 'Large (16 oz)', priceDeltaCents: 300 },
    ] },
  { slug: 'cold-brew-tonic', name: 'Cold Brew Tonic', section: 'drinks', category: 'drinks', priceCents: 900, image: '/images/gallery-bar.webp', description: 'Sample drink: slow cold brew over tonic, orange oils, plenty of ice.', ingredients: 'Cold brew coffee, tonic, orange', prepMinutes: 4, dietary: ['VEGAN', 'GLUTEN_FREE'], allergens: [] },
];

/** Menu sections in display order (sides added round 14). */
export const SEED_MENU_SECTIONS = [
  { slug: 'starters', name: 'Starters', sortOrder: 1, description: 'Small plates from the hearth to begin.' },
  { slug: 'mains', name: 'Mains', sortOrder: 2, description: 'Wood-fired mains, cooked to order.' },
  { slug: 'sides', name: 'Sides', sortOrder: 3, description: 'For the middle of the table.' },
  { slug: 'desserts', name: 'Desserts', sortOrder: 4, description: 'A sweet finish, made in-house daily.' },
  { slug: 'drinks', name: 'Drinks', sortOrder: 5, description: 'Cocktails, wine by the glass and zero-proof pours.' },
] as const;

/** 12 gallery items — at least two per category filter. */
export const SEED_GALLERY = [
  { id: 'seed-gallery-hero', category: 'ROOM' as const, imageUrl: '/images/interior-wide.webp', imageAlt: 'Dining room interior', caption: 'The dining room (sample)' },
  { id: 'seed-gallery-bar', category: 'BAR' as const, imageUrl: '/images/gallery-bar.webp', imageAlt: 'Bar', caption: 'The bar (sample)' },
  { id: 'seed-gallery-plating', category: 'FOOD' as const, imageUrl: '/images/gallery-plating.webp', imageAlt: 'Plating a dish', caption: 'From the pass (sample)' },
  { id: 'seed-gallery-room', category: 'EVENTS' as const, imageUrl: '/images/gallery-room.webp', imageAlt: 'Private room', caption: 'Private events (sample)' },
  { id: 'seed-gallery-chef', category: 'FOOD' as const, imageUrl: '/images/chef-portrait.webp', imageAlt: 'Head chef portrait', caption: 'Our head chef (sample)' },
  { id: 'seed-gallery-salmon', category: 'FOOD' as const, imageUrl: '/images/dish-cedar-salmon.webp', imageAlt: 'Cedar-plank salmon', caption: 'Cedar-plank salmon (sample)' },
  { id: 'seed-gallery-steak', category: 'FOOD' as const, imageUrl: '/images/dish-ember-steak.webp', imageAlt: 'Ember steak', caption: 'Ember steak, bone-marrow butter (sample)' },
  { id: 'seed-gallery-tart', category: 'FOOD' as const, imageUrl: '/images/dish-burnt-honey-tart.webp', imageAlt: 'Burnt honey tart', caption: 'Burnt honey tart (sample)' },
  { id: 'seed-gallery-hearth', category: 'ROOM' as const, imageUrl: '/images/hero-main.webp', imageAlt: 'Open hearth kitchen', caption: 'The open hearth (sample)' },
  { id: 'seed-gallery-suite', category: 'ROOM' as const, imageUrl: '/images/private-hearth-suite.webp', imageAlt: 'Hearth Suite private dining', caption: 'Hearth Suite (sample)' },
  { id: 'seed-gallery-evening-bar', category: 'BAR' as const, imageUrl: '/images/gallery-bar.webp', imageAlt: 'Evening service at the bar', caption: 'Evenings at the bar (sample)' },
  { id: 'seed-gallery-buyout', category: 'EVENTS' as const, imageUrl: '/images/private-buyout.webp', imageAlt: 'Full restaurant buyout set for an event', caption: 'Full buyout evenings (sample)' },
];

/** 6 placeholder team members (names stay clearly sample). */
export const SEED_TEAM = [
  { id: 'seed-team-chef', name: 'Sample Head Chef', roleTitle: 'Head Chef', photoUrl: '/images/chef-portrait.webp' as string | null, bio: 'Sample bio — replace with the real head chef story, training and cooking philosophy.' },
  { id: 'seed-team-gm', name: 'Sample General Manager', roleTitle: 'General Manager', photoUrl: null, bio: 'Sample bio — replace with the real general manager background and guest-care approach.' },
  { id: 'seed-team-sommelier', name: 'Sample Head Sommelier', roleTitle: 'Head Sommelier', photoUrl: null, bio: 'Sample bio — replace with the real sommelier credentials and wine programme notes.' },
  { id: 'seed-team-events', name: 'Sample Events Lead', roleTitle: 'Events Lead', photoUrl: null, bio: 'Sample bio — replace with the real events lead experience across private dining and buyouts.' },
  { id: 'seed-team-pastry', name: 'Sample Pastry Chef', roleTitle: 'Pastry Chef', photoUrl: null, bio: 'Sample bio — replace with the real pastry chef background and signature desserts.' },
  { id: 'seed-team-bar', name: 'Sample Bar Lead', roleTitle: 'Bar Lead', photoUrl: null, bio: 'Sample bio — replace with the real bar lead story and cocktail programme.' },
];

/** 5 story timeline entries. */
export const SEED_TIMELINE = [
  { id: 'seed-timeline-1', yearLabel: '2024', title: 'Sample: the idea', body: 'Sample timeline entry — replace with how the restaurant began.' },
  { id: 'seed-timeline-2', yearLabel: '2025', title: 'Sample: first service', body: 'Sample timeline entry — replace with opening night and the first menu.' },
  { id: 'seed-timeline-3', yearLabel: '2026', title: 'Sample: today', body: 'Sample timeline entry — replace with where the kitchen is headed now.' },
  { id: 'seed-timeline-4', yearLabel: '2025', title: 'Sample: the hearth arrives', body: 'Sample timeline entry — replace with the story of building the open-fire kitchen.' },
  { id: 'seed-timeline-5', yearLabel: '2026', title: 'Sample: private dining opens', body: 'Sample timeline entry — replace with the launch of suites, set menus and events.' },
];

/** 4 placeholder suppliers (never invented real businesses). */
export const SEED_SUPPLIERS = [
  { id: 'seed-supplier-farm', name: 'Sample Partner Farm', kind: 'Vegetables & herbs', distanceLabel: 'Sample: within 100 miles' },
  { id: 'seed-supplier-butcher', name: 'Sample Partner Butcher', kind: 'Dry-aged meats', distanceLabel: 'Sample: regional' },
  { id: 'seed-supplier-fish', name: 'Sample Partner Fishmonger', kind: 'Day-boat fish & shellfish', distanceLabel: 'Sample: coastal' },
  { id: 'seed-supplier-bakery', name: 'Sample Partner Bakery', kind: 'Sourdough & pastry', distanceLabel: 'Sample: same city' },
];

/** 12 FAQs across booking/dietary/visit topics. {restaurantName} is substituted by the seed. */
export const SEED_FAQS = [
  { id: 'seed-faq-booking', category: 'booking', question: 'How far ahead can I book?', answer: 'Bookings open 30 days ahead. Parties over 8 go through Private Dining enquiries.' },
  { id: 'seed-faq-deposit', category: 'deposit', question: 'When is a deposit required?', answer: 'Parties of 6+ and Chef\u2019s Counter bookings require a $25 per guest deposit.' },
  { id: 'seed-faq-cancel', category: 'booking', question: 'What is the cancellation policy?', answer: 'Free cancellation up to 24 hours before. No-shows forfeit the deposit.' },
  { id: 'seed-faq-allergen', category: 'allergen', question: 'Can you handle allergies?', answer: 'Tell us in the booking notes and filter the menu by allergen; the kitchen will confirm on arrival.' },
  { id: 'seed-faq-parking', category: 'parking', question: 'Where do I park?', answer: 'Sample answer — replace with real parking/transit details.' },
  { id: 'seed-faq-gift', category: 'gift', question: 'Do gift cards expire?', answer: 'No — {restaurantName} gift cards never expire and can be partially redeemed.' },
  { id: 'seed-faq-large', category: 'large-party', question: 'Can I book for more than 8?', answer: 'Yes, through Private Dining — suites seat 14 to 90 guests.' },
  { id: 'seed-faq-closed', category: 'booking', question: 'Which days are you closed?', answer: 'We are closed on Mondays.' },
  { id: 'seed-faq-dress', category: 'visit', question: 'Is there a dress code?', answer: 'Smart casual. We ask guests to avoid sportswear in the dining room in the evening.' },
  { id: 'seed-faq-children', category: 'visit', question: 'Are children welcome?', answer: 'Yes — children are welcome at lunch and early dinner; high chairs are available.' },
  { id: 'seed-faq-accessibility', category: 'visit', question: 'Is the restaurant accessible?', answer: 'Sample answer — replace with the real step-free entrance, restroom and table details.' },
  { id: 'seed-faq-ordering', category: 'ordering', question: 'Can I order for pickup or delivery?', answer: 'Yes — order online for pickup, or delivery within our local radius; dine-in-only drinks stay in-house.' },
];

/** 5 open roles for the careers page. */
export const SEED_CAREERS = [
  { slug: 'line-cook', title: 'Line Cook', department: 'KITCHEN' as const, type: 'FULL_TIME' as const, payRangeLabel: '$22–26/hr', description: 'Sample role description — replace before launch. Work the hearth station alongside the head chef.' },
  { slug: 'server', title: 'Server', department: 'FRONT_OF_HOUSE' as const, type: 'FULL_TIME' as const, payRangeLabel: '$18–22/hr + tips', description: 'Sample role description — replace before launch. Own a section and guide guests through the menu.' },
  { slug: 'bartender', title: 'Bartender', department: 'BAR' as const, type: 'PART_TIME' as const, payRangeLabel: '$20–24/hr + tips', description: 'Sample role description — replace before launch. Build the smoked and seasonal drinks list.' },
  { slug: 'host', title: 'Host', department: 'FRONT_OF_HOUSE' as const, type: 'PART_TIME' as const, payRangeLabel: '$18–20/hr', description: 'Sample role description — replace before launch. Run reservations, waitlist and first impressions.' },
  { slug: 'pastry-cook', title: 'Pastry Cook', department: 'KITCHEN' as const, type: 'FULL_TIME' as const, payRangeLabel: '$21–25/hr', description: 'Sample role description — replace before launch. Daily desserts, breads and the burnt honey tart.' },
];

export interface SeedEventTier {
  /** Tier row id is seed-tier-<eventSlug>-<key> (free RSVP keeps its legacy id). */
  key: string;
  id?: string;
  name: string;
  priceCents: number;
}
export interface SeedEvent {
  slug: string;
  title: string;
  category: 'TASTING' | 'CHEFS_TABLE' | 'CLASS' | 'FREE' | 'SPECIAL';
  daysFromNow: number;
  capacity: number;
  isFree: boolean;
  roomLabel: string;
  description: string;
  includes: string[];
  tiers: SeedEventTier[];
}

/** 6 upcoming published events, staggered so the list never looks stale. */
export const SEED_EVENTS: SeedEvent[] = [
  { slug: 'sample-pasta-class', title: 'Sample: Handmade Pasta Class', category: 'CLASS', daysFromNow: 10, capacity: 16, isFree: false, roomLabel: 'Dining Room', description: 'Sample event — replace with real programming. Roll, cut and sauce fresh pasta with our chefs, then sit down to eat it.', includes: ['All ingredients and equipment', 'Recipe cards to take home', 'Family-style pasta lunch'], tiers: [{ key: 'standard', name: 'Standard', priceCents: 7500 }, { key: 'pairing', name: 'With wine pairing', priceCents: 11000 }] },
  { slug: 'sample-tasting-night', title: 'Sample: Seasonal Tasting Night', category: 'TASTING', daysFromNow: 14, capacity: 40, isFree: false, roomLabel: 'Dining Room', description: 'Sample event — replace with real programming. Seven courses from the hearth following the season.', includes: ['Seven-course tasting menu', 'Welcome drink'], tiers: [{ key: 'standard', name: 'Standard', priceCents: 9500 }, { key: 'pairing', name: 'With pairing', priceCents: 14500 }] },
  { slug: 'sample-chefs-table', title: "Sample: Chef's Table Experience", category: 'CHEFS_TABLE', daysFromNow: 21, capacity: 8, isFree: false, roomLabel: "Chef's Counter", description: 'Sample event — replace with real programming. Eight counter seats, cooked and narrated by the head chef.', includes: ['Counter seating', 'Off-menu courses', 'Signed menu'], tiers: [{ key: 'standard', name: 'Standard', priceCents: 9500 }, { key: 'pairing', name: 'With pairing', priceCents: 14500 }] },
  { slug: 'sample-community-rsvp', title: 'Sample: Neighbourhood Open Evening (Free RSVP)', category: 'FREE', daysFromNow: 28, capacity: 60, isFree: true, roomLabel: 'Bar & Patio', description: 'Sample event — replace with real programming. Meet the team, taste from the new menu, no ticket needed.', includes: ['Welcome pour', 'Menu tastings'], tiers: [{ key: 'free', id: 'seed-tier-sample-community-rsvp', name: 'Free RSVP', priceCents: 0 }] },
  { slug: 'sample-wine-dinner', title: 'Sample: Grower Wine Dinner', category: 'SPECIAL', daysFromNow: 35, capacity: 30, isFree: false, roomLabel: 'Oak Room', description: 'Sample event — replace with real programming. Five courses matched to small-grower wines with our sommelier.', includes: ['Five-course menu', 'Wine pairings', 'Tasting notes'], tiers: [{ key: 'standard', name: 'Standard', priceCents: 13500 }, { key: 'pairing', name: 'With cellar pours', priceCents: 18500 }] },
  { slug: 'sample-harvest-supper', title: 'Sample: Harvest Supper', category: 'SPECIAL', daysFromNow: 42, capacity: 48, isFree: false, roomLabel: 'Dining Room', description: 'Sample event — replace with real programming. A long-table supper celebrating the season\u2019s produce.', includes: ['Long-table seating', 'Shared platters', 'Welcome drink'], tiers: [{ key: 'standard', name: 'Standard', priceCents: 8500 }, { key: 'pairing', name: 'With pairing', priceCents: 12500 }] },
];

/** Review enrichment rotations (rating plan/average stay in seed.ts). */
export const SEED_REVIEW_DISH_TAGS = [
  'Cedar-Plank Salmon', 'Ember Steak', 'Wild Mushroom Risotto',
  'Charred Leeks', 'Burnt Honey Tart', '12-Hour Short Rib',
  'Smoked Oak Old Fashioned', 'Herb-Roast Half Chicken',
];
export const SEED_REVIEW_OCCASIONS = [
  'Date night', 'Birthday', 'Anniversary', 'Family dinner',
  'Business dinner', 'Weekend lunch', 'Celebration',
];
