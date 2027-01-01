import { expect, it } from "vitest";

import { withoutMarkup } from "./notify";

it("retire les balises qu'un système afficherait comme du HTML", () => {
  expect(withoutMarkup('<img src="x"> Réunion & goûter')).toBe(
    '‹img src="x"› Réunion & goûter'
  );
});
