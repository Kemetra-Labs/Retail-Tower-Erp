import { useOverlayFocus } from "@/next/ui";
import { cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, test } from "vitest";

/**
 * RT-1786 an overlay releases on close only the `inert` it set: a bottom bar an inspector sheet
 * already holds inert stays inert after a dialog over that sheet closes.
 */
function Overlay() {
  const ref = useRef<HTMLDivElement>(null);
  useOverlayFocus(ref, () => {});
  return (
    <div ref={ref}>
      <button type="button">Cancel</button>
    </div>
  );
}

function Root({ open, bottomInert }: Readonly<{ open: boolean; bottomInert: boolean }>) {
  return (
    <div data-ui="vnext">
      <div className="d-app" />
      <nav className="d-bottom" inert={bottomInert || undefined} />
      {open ? <Overlay /> : null}
    </div>
  );
}

afterEach(cleanup);

describe("useOverlayFocus inert ownership", () => {
  test("a bar that was already inert stays inert after the overlay closes", () => {
    const { rerender, container } = render(<Root open bottomInert />);
    const bottom = container.querySelector(".d-bottom") as HTMLElement;
    const app = container.querySelector(".d-app") as HTMLElement;
    expect(app.hasAttribute("inert")).toBe(true);
    rerender(<Root open={false} bottomInert />);
    expect(bottom.hasAttribute("inert")).toBe(true);
    expect(app.hasAttribute("inert")).toBe(false);
  });

  test("what the overlay made inert is released", () => {
    const { rerender, container } = render(<Root open bottomInert={false} />);
    const bottom = container.querySelector(".d-bottom") as HTMLElement;
    expect(bottom.hasAttribute("inert")).toBe(true);
    rerender(<Root open={false} bottomInert={false} />);
    expect(bottom.hasAttribute("inert")).toBe(false);
  });
});
