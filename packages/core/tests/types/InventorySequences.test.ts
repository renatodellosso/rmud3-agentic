import Rand from "rand-seed";
import { DirectInventory, MultipleInventory } from "../../src/types/Inventory";
import { ItemInstance } from "../../src/types/item";

test.each(["forge", "vault", "overflow"])(
  "mixed inventory operations conserve items and respect both weight limits (seed %s)",
  (seed) => {
    const random = new Rand(seed);
    const bag = new DirectInventory([], 2);
    const vault = new DirectInventory([], 3);
    const inventory = new MultipleInventory([bag, vault]);
    // Coal and iron ore each weigh half a unit. Track counts independently
    // of how the game splits stacks between the two stores.
    const counts = { coal: 0, ironOre: 0 };

    for (let step = 0; step < 100; step++) {
      const id = random.next() < 0.5 ? "coal" : "ironOre";
      const amount = 1 + Math.floor(random.next() * 8);
      const used = counts.coal + counts.ironOre;
      if (random.next() < 0.5) {
        const accepted = Math.min(amount, 10 - used);
        expect(inventory.add(new ItemInstance(id, amount))).toBe(accepted);
        counts[id] += accepted;
      } else {
        const removed = Math.min(amount, counts[id]);
        expect(inventory.removeById(id, amount)).toBe(removed);
        counts[id] -= removed;
      }

      expect(inventory.getCountById("coal")).toBe(counts.coal);
      expect(inventory.getCountById("ironOre")).toBe(counts.ironOre);
      expect(inventory.getUsedWeight()).toBe((counts.coal + counts.ironOre) / 2);
      expect(bag.getUsedWeight()).toBeLessThanOrEqual(2);
      expect(vault.getUsedWeight()).toBeLessThanOrEqual(3);
      expect(inventory.getItems().every((stack) => stack.amount > 0)).toBe(true);
    }
  }
);

test("merging stacks cannot shorten an existing cooldown or roll back the last action", () => {
  const bag = new DirectInventory();
  const first = new ItemInstance("healthPotion5", 2);
  first.canActAt = new Date(9000);
  first.lastActedAt = new Date(1000);
  const next = new ItemInstance("healthPotion5", 3);
  next.canActAt = new Date(7000);
  next.lastActedAt = new Date(3000);
  bag.add(first);
  bag.add(next);

  expect(bag.items).toMatchObject([{
    definitionId: "healthPotion5",
    amount: 5,
    canActAt: new Date(9000),
    lastActedAt: new Date(3000),
  }]);
});
