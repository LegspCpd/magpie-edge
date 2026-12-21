/**
 * The marketplace's vendor plugins, as this deployment serves them.
 *
 * magpie ships a community OpenCode plugin per retired subscription
 * (`@magpie-community/opencode-<vendor>-auth`): each reads that vendor's
 * client sign-in from the machine it runs on and speaks the vendor's own
 * protocol. `magpie-community` publishes them to npm, and magpie runs them in
 * its JS plugin host — a long-lived process with a filesystem.
 *
 * Neither of those exists in a Cloud Function, so each of those plugins is
 * here as a built-in adapter with the part that survives: the vendor's base
 * URL, the headers its own client must send, and its model list. The sign-in
 * itself is *imported* — a token, a key or a cookie copied from the machine
 * where the vendor's CLI is signed in, which is what magpie's own
 * `accounts import` does — and then served from the deployment.
 */
import type { AuthStyle, Protocol } from "../types.js";

/** How an account of this vendor travels, as far as requests are concerned. */
export type AccountKind = "apikey" | "token" | "cookie";

export interface Account {
  id: string;
  vendor: string;
  kind: AccountKind;
  label?: string;
  /** An API key or an access token, depending on `kind`. */
  key?: string;
  cookie?: string;
  refreshToken?: string;
  expiresAt?: number;
  /** Vendor ids a request needs beside the token (an org, a team, a project). */
  extra?: Record<string, string>;
  importedAt: number;
}

export interface VendorSpec {
  /** The provider id magpie uses for it (`grok`, `cursor`, `qoder`, …). */
  id: string;
  name: string;
  /** The npm package it replaces, for a reader who knows the marketplace. */
  pkg: string;
  api: Protocol;
  base: Partial<Record<Protocol, string>>;
  auth: AuthStyle;
  /** What a user imports, in the vendor's own words. */
  importKind: AccountKind;
  /** Where the vendor's client keeps that sign-in, for the import hint. */
  importFrom: string;
  models: string[];
  /** Headers the vendor's own client sends with every request. */
  headers?: (account: Account) => Record<string, string>;
  /** A base URL the operator must supply (the vendor's own client computes it). */
  needsBase?: boolean;
  /** Why it cannot be served here, when it cannot. */
  unavailable?: string;
}
