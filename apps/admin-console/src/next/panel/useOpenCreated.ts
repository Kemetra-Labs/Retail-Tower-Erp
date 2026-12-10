import { useEffect, useRef } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { PANEL_PARAM } from "./param";

/**
 * After a create sheet records its record: open the new record's page. The sheet's own history
 * entry becomes the record (Back returns to the list, not the sheet) only while the URL still shows
 * that sheet; the URL is read when the create answers, not when Save was pressed (Back may have
 * closed the sheet since). A create that answers after the caller left the page (Back twice) must
 * not pull them back, so it does nothing then. (RT-1753 open-count, RT-1755 new transfer.)
 */
export function useOpenCreated(panel: string): (path: string) => void {
  const navigate = useNavigate();
  const [params] = useSearchParams();
  const paramsNow = useRef(params);
  paramsNow.current = params;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  return (path) => {
    if (!mounted.current) return;
    void navigate(path, { replace: paramsNow.current.get(PANEL_PARAM) === panel });
  };
}
