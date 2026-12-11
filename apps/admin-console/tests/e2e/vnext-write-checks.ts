import type { Page } from "./fixtures";

/** RT-1761/1762: layout checks shared by the VNext Sales write specs. */

/** Elements under 44px at the current width, in main and in the side sheet and dialogs. */
export async function smallTargets(page: Page) {
  return page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        "main a, main button, main select, main input, [data-ui=vnext] .d-prod-drawer button, [data-ui=vnext] .d-prod-drawer select, [data-ui=vnext] .d-prod-drawer input, [data-ui=vnext] .d-dialog button",
      ),
    ]
      .filter((el) => el.offsetParent !== null && !el.closest(".d-sr"))
      // A check or switch is hit through its whole label.
      .map((el) => el.closest<HTMLElement>("label.d-check, label.d-switch") ?? el)
      .map((el) => {
        const box = el.getBoundingClientRect();
        return { t: el.textContent?.trim(), h: box.height, w: box.width };
      })
      .filter((x) => x.h > 0 && (x.h < 44 || x.w < 44)),
  );
}

export async function sideways(page: Page) {
  return page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
}
