import type { IssueDraft } from "@/lib/pairingLogic";
import { fireEvent, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, test, vi } from "vitest";

const role = vi.hoisted(() => ({ current: "owner" }));
vi.mock("@/context/ActiveContextProvider", () => ({
  useActiveContextValue: () => ({
    context: { active_tenant: { id: "t1" }, active_role_code: role.current },
  }),
}));

const GET = vi.fn();
const POST = vi.fn();
vi.mock("@/generated/client", () => ({
  apiClient: { GET: (...a: unknown[]) => GET(...a), POST: (...a: unknown[]) => POST(...a) },
}));

import { setLocale } from "@/i18n/locale";
import { EMPTY_ISSUE_DRAFT, isEdited } from "@/lib/pairingLogic";
import { useReceiptPrefill } from "@/lib/useReceiptPrefill";
import { StoreReceiptSection } from "@/stores/StoreReceiptSection";
import { STORE_ID, renderWithQuery } from "./cash-policy-fixtures";

const OTHER = "0190f000-0000-7000-8000-0000000000a2";
const saved = {
  revisionId: "0190f000-0000-7000-8000-0000000000d1",
  branchName: "Nasr City",
  branchAddress: "1 Street",
  taxRegistrationId: "123-456",
  updatedAt: "2026-12-26T08:00:00Z",
  updatedByUserId: "0190f000-0000-7000-8000-0000000000c1",
};
const ok = (current: unknown, storeId = STORE_ID) => ({
  data: { storeId, current },
  response: { status: 200 },
});

beforeEach(() => {
  role.current = "owner";
  GET.mockReset();
  POST.mockReset();
  setLocale("en");
});

describe("StoreReceiptSection (RTV-166)", () => {
  test("says nothing is saved, then saves the typed details against no revision", async () => {
    GET.mockResolvedValue(ok(null));
    POST.mockResolvedValue({ data: ok(saved).data, response: { status: 200 } });
    renderWithQuery(<StoreReceiptSection storeId={STORE_ID} />);
    await screen.findByText(/Nothing saved yet/);
    const type = (label: string, value: string) =>
      fireEvent.change(screen.getByLabelText(label), { target: { value } });
    fireEvent.click(screen.getByRole("button", { name: "Save receipt details" }));
    expect(await screen.findByText("Fill in all three fields.")).toBeDefined();
    expect(POST).not.toHaveBeenCalled();

    type("Store name on receipts", " Nasr City ");
    type("Store address on receipts", "1 Street");
    type("Tax registration id", "123-456");
    fireEvent.click(screen.getByRole("button", { name: "Save receipt details" }));
    await screen.findByText(/Saved\. Tills pick it up/);
    expect(POST.mock.calls[0]?.[1]).toMatchObject({
      params: { path: { store_id: STORE_ID } },
      body: { expectedRevisionId: null, branchName: "Nasr City" },
    });
  });

  test("on a 409 reads again and says someone else changed them", async () => {
    GET.mockResolvedValue(ok(saved));
    POST.mockResolvedValue({ error: {}, response: { status: 409 } });
    renderWithQuery(<StoreReceiptSection storeId={STORE_ID} />);
    fireEvent.click(await screen.findByRole("button", { name: "Save receipt details" }));
    await screen.findByText(/Someone else changed/);
    expect(GET).toHaveBeenCalledTimes(2);
  });

  test("moving to another store never carries the typed draft with it", async () => {
    GET.mockImplementation((_path, init: { params: { path: { store_id: string } } }) =>
      Promise.resolve(ok(null, init.params.path.store_id)),
    );
    function Two() {
      const [storeId, setStoreId] = useState(STORE_ID);
      return (
        <>
          <button type="button" onClick={() => setStoreId(storeId === STORE_ID ? OTHER : STORE_ID)}>
            jump
          </button>
          <StoreReceiptSection storeId={storeId} />
        </>
      );
    }
    renderWithQuery(<Two />);
    const jump = () => fireEvent.click(screen.getByRole("button", { name: "jump" }));
    const name = () => screen.getByLabelText("Store name on receipts") as HTMLInputElement;
    await screen.findByText(/Nothing saved yet/);
    jump();
    await screen.findByText(/Nothing saved yet/);
    fireEvent.change(name(), { target: { value: "Second store" } });
    jump();
    // Both reads are cached now, so no loading state unmounts the form.
    expect(name().value).toBe("");
  });

  test("a store manager reads without a form; store staff get nothing and nothing is requested", async () => {
    role.current = "store_manager";
    GET.mockResolvedValue(ok(saved));
    const { unmount } = renderWithQuery(<StoreReceiptSection storeId={STORE_ID} />);
    await screen.findByText("Nasr City");
    expect(screen.queryByRole("button", { name: "Save receipt details" })).toBeNull();
    unmount();
    GET.mockClear();
    role.current = "store_staff";
    renderWithQuery(<StoreReceiptSection storeId={STORE_ID} />);
    expect(screen.queryByText("Receipt details")).toBeNull();
    expect(GET).not.toHaveBeenCalled();
  });
});

describe("pairing form pre-fill", () => {
  function Form() {
    const [values, setValues] = useState<IssueDraft>(EMPTY_ISSUE_DRAFT);
    const set = (patch: Partial<IssueDraft>) => setValues((v) => ({ ...v, ...patch }));
    useReceiptPrefill(values, set);
    return (
      <>
        <input
          aria-label="store"
          value={values.storeId}
          onChange={(e) => set({ storeId: e.target.value })}
        />
        <input
          aria-label="name"
          value={values.branchName}
          onChange={(e) => set({ branchName: e.target.value })}
        />
        <input aria-label="tax" value={values.taxRegistrationId} readOnly />
      </>
    );
  }
  const value = (label: string) => (screen.getByLabelText(label) as HTMLInputElement).value;
  const choose = (storeId: string) =>
    fireEvent.change(screen.getByLabelText("store"), { target: { value: storeId } });

  test("fills from the chosen store, follows a change of store, and keeps what was typed", async () => {
    GET.mockImplementation((_path, init: { params: { path: { store_id: string } } }) =>
      Promise.resolve(init.params.path.store_id === STORE_ID ? ok(saved) : ok(null, OTHER)),
    );
    renderWithQuery(<Form />);
    expect(GET).not.toHaveBeenCalled();
    choose(STORE_ID);
    await waitFor(() => expect(value("name")).toBe("Nasr City"));
    expect(value("tax")).toBe("123-456");
    // The other store has nothing saved: what was filled for the first one is taken back.
    choose(OTHER);
    await waitFor(() => expect(value("tax")).toBe(""));
    fireEvent.change(screen.getByLabelText("name"), { target: { value: "Typed" } });
    choose(STORE_ID);
    await waitFor(() => expect(value("tax")).toBe("123-456"));
    expect(value("name")).toBe("Typed");
  });

  test("takes the first store's details back while the next one cannot be read, also after a remount", async () => {
    GET.mockImplementation((_path, init: { params: { path: { store_id: string } } }) =>
      init.params.path.store_id === STORE_ID
        ? Promise.resolve(ok(saved))
        : Promise.resolve({ error: {}, response: { status: 500 } }),
    );
    function Remounting() {
      const [values, setValues] = useState<IssueDraft>(EMPTY_ISSUE_DRAFT);
      const [shown, setShown] = useState(true);
      const set = (patch: Partial<IssueDraft>) => setValues((v) => ({ ...v, ...patch }));
      return (
        <>
          <button type="button" onClick={() => setShown((v) => !v)}>
            step
          </button>
          <span data-testid="draft">{`${values.storeId}|${values.branchName}|${values.taxRegistrationId}`}</span>
          {shown ? <Step values={values} set={set} /> : null}
        </>
      );
    }
    function Step({
      values,
      set,
    }: Readonly<{ values: IssueDraft; set: (patch: Partial<IssueDraft>) => void }>) {
      useReceiptPrefill(values, set);
      return (
        <input
          aria-label="store"
          value={values.storeId}
          onChange={(e) => set({ storeId: e.target.value })}
        />
      );
    }
    renderWithQuery(<Remounting />);
    const draft = () => screen.getByTestId("draft").textContent;
    choose(STORE_ID);
    await waitFor(() => expect(draft()).toBe(`${STORE_ID}|Nasr City|123-456`));
    fireEvent.click(screen.getByRole("button", { name: "step" }));
    fireEvent.click(screen.getByRole("button", { name: "step" }));
    choose(OTHER);
    await waitFor(() => expect(draft()).toBe(`${OTHER}||`));
  });

  test("a filled field the person clears stays empty after a remount, and counts as an edit", async () => {
    GET.mockResolvedValue(ok(saved));
    const draft: { current: IssueDraft } = { current: EMPTY_ISSUE_DRAFT };
    function Restoring() {
      const [values, setValues] = useState<IssueDraft>(EMPTY_ISSUE_DRAFT);
      const [step, setStep] = useState(0);
      draft.current = values;
      const set = (patch: Partial<IssueDraft>) => setValues((v) => ({ ...v, ...patch }));
      return (
        <>
          <button type="button" onClick={() => setStep((n) => n + 1)}>
            step
          </button>
          <button type="button" onClick={() => set({ storeId: STORE_ID })}>
            pick
          </button>
          <button type="button" onClick={() => set({ branchName: "" })}>
            clear
          </button>
          <Step key={step} values={values} set={set} />
        </>
      );
    }
    function Step({
      values,
      set,
    }: Readonly<{ values: IssueDraft; set: (patch: Partial<IssueDraft>) => void }>) {
      useReceiptPrefill(values, set);
      return <span data-testid="name">{values.branchName}</span>;
    }
    renderWithQuery(<Restoring />);
    const name = () => screen.getByTestId("name").textContent;
    fireEvent.click(screen.getByRole("button", { name: "pick" }));
    await waitFor(() => expect(name()).toBe("Nasr City"));
    expect(isEdited(draft.current, EMPTY_ISSUE_DRAFT, "branchName")).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "clear" }));
    fireEvent.click(screen.getByRole("button", { name: "step" }));
    expect(name()).toBe("");
    expect(isEdited(draft.current, EMPTY_ISSUE_DRAFT, "branchName")).toBe(true);
  });
});
