import { useEffect, useState } from "react";
import { useQueryClient, type QueryClient } from "@tanstack/react-query";
import { keys, useScanStatus } from "./queries";

export function refreshLibrary(client: QueryClient) {
  const affected = new Set([
    "home", "media-list", "genres", "search", "media", "title-group", "grouped-cards", "franchise",
    keys.folders[0], keys.watchlist[0], keys.history[0],
  ]);
  void client.invalidateQueries({ predicate: query => affected.has(String(query.queryKey[0])) });
}

/** Copying may finish after the user leaves Settings. Follow the in-app scan until its data is ready. */
export function useMediaImport() {
  const client = useQueryClient();
  const [tracking, setTracking] = useState(false);
  const { data, refetch, isError } = useScanStatus(false, tracking);
  useEffect(() => {
    const imported = () => {
      void client.invalidateQueries({ queryKey: ["browse"] });
      void client.invalidateQueries({ queryKey: keys.folders });
      void client.invalidateQueries({ queryKey: keys.imports });
      void refetch().then(result => {
        if (result.data?.running && !result.isError) setTracking(true);
        else refreshLibrary(client);
      });
    };
    window.addEventListener("moa:media-imported", imported);
    return () => window.removeEventListener("moa:media-imported", imported);
  }, [client, refetch]);
  useEffect(() => {
    if (!tracking || (data?.running && !isError)) return;
    setTracking(false);
    refreshLibrary(client);
  }, [tracking, data, isError, client]);
}
