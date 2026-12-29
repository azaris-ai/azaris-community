#!/usr/bin/env python3
"""The apps Azaris Community reaches through their REST APIs (Python standard library only).

  provider_tools.py list           app ids and tool counts, as JSON
  provider_tools.py tools <app>    the tools an account offers
  provider_tools.py check <app>    one live credential check
  provider_tools.py call <app>     run one tool

Everything but `list` reads one JSON object from stdin: {creds, options, tool,
args, approved}, and prints one JSON object. The Community server starts this
script for each call. It alone holds the credentials: the agent never sees
them, and only the server can say that the owner approved a call. A tool that
needs the owner's yes answers {"ask": question} and does nothing until the
server calls again with approved set.

Nothing here logs a credential, every upstream body is scrubbed of credential
values, and requests never follow redirects or use environment proxies.
"""

from __future__ import annotations

import base64
import datetime as _dt
import hashlib
import ipaddress
import json
import math
import os
import re
import socket
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid

MAX_TEXT = 60_000
MAX_BODY = 4 << 20
TIMEOUT = 30
PATH_RE = re.compile(r"/[A-Za-z0-9/_\-.~%:,@]*")
# Characters nobody has to encode. An encoded one is a second spelling of a
# path, which the lists of what needs a yes would not recognise.
PLAIN = re.compile(r"[A-Za-z0-9/\\._~%$\-\x00-\x20\x7f]")
UNSURE = "This may or may not have gone through. Look before you try again, and tell your owner what you see."
# Some services take the method from here instead.
OVERRIDES = {"_method", "x-http-method", "x-http-method-override", "x-method-override"}


class ToolError(Exception):
    """A message that is safe to show the model and the owner."""

    down = False  # the service answered that it did nothing


class NoAnswer(ToolError):
    """The service didn't answer, so a change may have gone through."""


class Refused(ToolError):
    """The service no longer takes the saved key or sign-in."""


class NeedsOK(Exception):
    """The owner has to say yes first. money: every time, never for good.
    scope: what kind of call it is, so a lasting yes covers no other kind."""

    def __init__(self, question: str, money: bool = False, scope: str = "", cost=None):
        super().__init__(question)
        self.money, self.scope, self.cost = money, scope, cost


# ---------------------------------------------------------------- HTTP ----


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401
        return None  # credentials never follow a redirect


_OPENER = urllib.request.build_opener(_NoRedirect, urllib.request.ProxyHandler({}))


def require_public_host(host: str) -> None:
    """Refuse hosts that resolve to private, loopback or reserved addresses."""
    host = (host or "").strip().lower().rstrip(".")
    if not host or "." not in host or host == "localhost":
        raise ToolError("The address must be a public internet hostname.")
    try:
        ipaddress.ip_address(host)
        raise ToolError("IP-literal addresses are blocked.")
    except ValueError:
        pass
    for suffix in (".localhost", ".local", ".internal", ".home.arpa", ".lan", ".corp", ".intranet", ".localdomain"):
        if host.endswith(suffix):
            raise ToolError("Private network names are blocked.")
    try:
        infos = socket.getaddrinfo(host, 443, proto=socket.IPPROTO_TCP)
    except OSError:
        raise ToolError("Could not resolve the address. Check the URL.") from None
    for info in infos:
        ip = ipaddress.ip_address(info[4][0])
        if not ip.is_global or ip.is_multicast:
            raise ToolError("Blocked connection to a private or non-public network address.")


def http(method: str, url: str, headers: dict | None = None, body: bytes | None = None,
         timeout: int = TIMEOUT, public_check: bool = False):
    """Returns (status, headers, body bytes). Never raises for HTTP statuses."""
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme != "https" or parsed.username or parsed.password:
        raise ToolError("Only plain HTTPS addresses are allowed.")
    if public_check:
        require_public_host(parsed.hostname or "")
    req = urllib.request.Request(url, data=body, method=method)
    req.add_header("User-Agent", "azaris-community-provider-tools/1.0")
    for k, v in (headers or {}).items():
        req.add_header(k, v)
    try:
        with _OPENER.open(req, timeout=timeout) as resp:
            return resp.status, resp.headers, resp.read(MAX_BODY)
    except urllib.error.HTTPError as e:
        try:
            data = e.read(MAX_BODY)
        except Exception:  # noqa: BLE001
            data = b""
        return e.code, e.headers, data
    except (urllib.error.URLError, TimeoutError, OSError):
        raise NoAnswer("Could not reach the service. The request timed out or the connection failed; try again shortly.") from None


def b64(text: str) -> str:
    return base64.b64encode(text.encode()).decode()


# ------------------------------------------------------------ adapters ----

def P(name, desc, where="query", required=False, kind="string"):
    return {"name": name, "desc": desc, "in": where, "required": required, "type": kind}


def T(name, desc, path, *params):
    return {"name": name, "desc": desc, "path": path, "params": list(params), "method": "GET"}


def W(name, desc, method, path, *params, ask="", money=False, switch=False):
    """A tool that changes something. ask: what the owner is asked before it
    runs. switch: it is only there once the owner allowed it on the card."""
    return {"name": name, "desc": desc, "path": path, "params": list(params), "method": method,
            "ask": ask, "money": money, "switch": switch}


def B(name, desc, required=False, kind="string"):
    return P(name, desc, "body", required, kind)


PAGE = (P("page", "Page number.", kind="integer"), P("per_page", "Results per page.", kind="integer"))


class Adapter:
    """A REST API. Subclasses add sign-in and their base URL."""

    id = ""
    title = ""
    base = ""
    tools: list = []
    api_get = True
    api_write = False  # <id>_api_request takes any method instead of GET only
    # <id>_api_request asks before every change, except the ones in
    # free_paths. Paths are compared in lower case, without a final slash.
    free_paths: list = []  # (method regex, whole path regex): lookups and everyday changes
    ask_paths: list = []  # (method regex, path regex, question[, money]): a better question for some
    path_allow: list | None = None  # regexes the escape hatch is limited to
    path_deny: list = []
    user_host = False
    wait = TIMEOUT  # seconds an answer may take

    def __init__(self, creds: dict, options: dict | None = None, approved: bool = False):
        self.options, self.approved = options or {}, approved
        self.creds = {k: str(v) for k, v in (creds or {}).items() if v is not None}
        self.secrets = {v for v in self.creds.values() if len(v) >= 6}

    # -- hooks
    def base_url(self) -> str:
        return self.base

    def auth(self, headers: dict, query: dict, method: str, path: str) -> None:  # pragma: no cover
        pass

    def reauth(self) -> bool:
        return False

    def check_path(self) -> str:
        return self.tools[0]["path"]

    # -- plumbing
    def scrub(self, text: str) -> str:
        for s in sorted(self.secrets, key=len, reverse=True):
            text = text.replace(s, "[redacted]")
        return text

    def remember(self, secret: str) -> str:
        if secret and len(secret) >= 6:
            self.secrets.add(secret)
        return secret

    def request(self, path: str, query: dict | None = None, retry: bool = True, method: str = "GET", body=None):
        q = {k: v for k, v in (query or {}).items() if v not in (None, "")}
        if OVERRIDES & {str(k).strip().lower() for k in [*q, *(body if isinstance(body, dict) else ())]}:
            raise ToolError("Say what to do in method, not in a parameter.")
        headers = {"Accept": "application/json"}
        self.auth(headers, q, method, path)
        url = self.base_url().rstrip("/") + path
        if q:
            url += ("&" if "?" in url else "?") + urllib.parse.urlencode(
                {k: (",".join(map(str, v)) if isinstance(v, list) else v) for k, v in q.items()})
        extra = {} if self.wait == TIMEOUT else {"timeout": self.wait}
        if body is not None:
            headers.setdefault("Content-Type", "application/json")
            form = headers["Content-Type"] == "application/x-www-form-urlencoded"
            extra["body"] = (urllib.parse.urlencode(body) if form else json.dumps(body)).encode()
        try:
            status, _, data = http(method, url, headers, public_check=self.user_host, **extra)
        except NoAnswer:
            if method == "GET":
                raise
            raise NoAnswer(f"{self.title} didn't answer. {UNSURE}") from None
        if status == 401 and retry and self.reauth():
            return self.request(path, query, False, method, body)
        return status, data

    def get(self, path: str, query: dict | None = None):
        return self.send("GET", path, query)

    def send(self, method: str, path: str, query: dict | None = None, body=None) -> str:
        if method == "GET" and body is None:
            status, data = self.request(path, query)
        else:
            status, data = self.request(path, query, method=method, body=body)
        text = data.decode("utf-8", "replace")
        if status == 401:
            raise Refused(f"{self.title} no longer accepts the saved key or sign-in.")
        if status == 403:
            raise ToolError(f"{self.title} doesn't allow this with the saved key or sign-in (HTTP 403). It may lack a permission; ask the owner to check {self.title} in Integrations.")
        if status == 404:
            raise ToolError(f"{self.title} found nothing at that path (HTTP 404).")
        if status == 429:
            raise ToolError(f"{self.title} rate limit reached. Wait a minute and try again.")
        if status < 200 or status >= 300:
            detail = self.scrub(text.strip().replace("\n", " "))[:600]
            unsure = UNSURE if method != "GET" and status >= 500 else ""
            problem = ToolError(" ".join(filter(None, (f"{self.title} returned HTTP {status}.", detail, unsure))))
            problem.down = 400 <= status < 500 and status != 408
            raise problem
        return self.clip(text)

    def clip(self, text: str) -> str:
        try:
            parsed = json.loads(text) if text.strip() else {"done": True}
            text = json.dumps(parsed, ensure_ascii=False, separators=(",", ":"))
        except ValueError:
            pass
        text = self.scrub(text)
        if len(text) > MAX_TEXT:
            text = text[:MAX_TEXT] + f"\n[truncated: {len(text)} characters; narrow the request or use paging]"
        return text

    def ok(self, question: str, money: bool = False, scope: str = "") -> None:
        """Stops here until the owner has said yes to this call."""
        if question and not self.approved:
            raise NeedsOK(question, money, scope)

    def question(self, method: str, path: str) -> tuple:
        """What to ask before a call the tool list says nothing about."""
        where = plain_path(path)
        if method == "GET":
            return "", False
        for verb, pattern, text, *money in self.ask_paths:
            if re.fullmatch(verb, method) and re.search(pattern, where, re.I):
                return text, bool(money and money[0])
        if method == "DELETE":
            return f"Delete this in {self.title}?", False
        if any(re.fullmatch(verb, method) and re.fullmatch(pattern, where, re.I) for verb, pattern in self.free_paths):
            return "", False
        return f"Make this change in {self.title}?", False

    def validate_path(self, path: str) -> str:
        path = (path or "").strip()
        if "?" in path:
            raise ToolError("Put query parameters in params, not in path.")
        if not PATH_RE.fullmatch(path) or "//" in path or re.search(r"/\.{1,2}(/|$)", path):
            raise ToolError("path must be an API path relative to the base address, such as /v1/items.")
        for code in re.findall(r"%(.{0,2})", path):
            if not re.fullmatch(r"[0-9A-Fa-f]{2}", code) or PLAIN.fullmatch(chr(int(code, 16))):
                raise ToolError("Write the letters, digits and signs in path as they are, not encoded.")
        where = plain_path(path)
        if any(re.search(p, where, re.I) for p in self.path_deny):
            raise ToolError("That path is not available from Azaris.")
        if self.path_allow is not None and not any(re.fullmatch(p, where, re.I) for p in self.path_allow):
            raise ToolError("That path is not one of the read-only endpoints Azaris allows for this service.")
        return path

    def available(self) -> list:
        return [t for t in self.tools if not t.get("switch") or self.options.get("allow")]

    def tool_list(self) -> list:
        out = []
        for t in self.available():
            props, req = {}, []
            for p in t["params"]:
                props[p["name"]] = {"type": p["type"], "description": p["desc"]}
                if p["type"] == "array":
                    props[p["name"]]["items"] = {}
                if p["required"]:
                    req.append(p["name"])
            read = t["method"] == "GET"
            props["params"] = {"type": "object", "description": "Extra query parameters to pass through." if read else "Extra fields for the request body.", "additionalProperties": True}
            note = " Read-only." if read else " Your owner is asked before it runs." if t.get("ask") else ""
            out.append({"name": t["name"], "description": t["desc"] + note,
                        "inputSchema": {"type": "object", "properties": props, "required": req},
                        "annotations": {"readOnlyHint": read}})
        if self.api_get:
            props = {"path": {"type": "string", "description": "Path such as /v1/items."},
                     "params": {"type": "object", "description": "Query parameters.", "additionalProperties": True}}
            if self.api_write:
                props["method"] = {"type": "string", "description": "GET (default), POST, PUT, PATCH or DELETE."}
                props["body"] = {"type": "object", "description": "The JSON body of a POST, PUT or PATCH.", "additionalProperties": True}
                name, text = f"{self.id}_api_request", f"Call any other {self.title} API endpoint, relative to {self.public_base()}. Your owner is asked before most changes."
            else:
                name, text = f"{self.id}_api_get", f"Read any other {self.title} API endpoint (GET only) relative to {self.public_base()}. Read-only."
            out.append({"name": name, "description": text, "inputSchema": {"type": "object", "properties": props, "required": ["path"]},
                        "annotations": {"readOnlyHint": not self.api_write}})
        return out

    def public_base(self) -> str:
        return self.base or "the service's API"

    def call(self, name: str, args: dict) -> str:
        args = args if isinstance(args, dict) else {}
        extra = args.get("params") if isinstance(args.get("params"), dict) else {}
        if self.api_get and name == f"{self.id}_api_get":
            return self.get(self.validate_path(str(args.get("path", ""))), extra)
        if self.api_get and self.api_write and name == f"{self.id}_api_request":
            method = str(args.get("method") or "GET").strip().upper()
            if method not in ("GET", "POST", "PUT", "PATCH", "DELETE"):
                raise ToolError("method must be GET, POST, PUT, PATCH or DELETE.")
            path = self.validate_path(str(args.get("path", "")))
            body = args.get("body") if method != "GET" else None
            if body is not None and not isinstance(body, dict):
                raise ToolError("body must be a JSON object.")
            self.ok(*self.question(method, path), scope=method + " " + path_kind(path))
            return self.send(method, path, extra, body)
        for t in self.available():
            if t["name"] != name:
                continue
            read = t["method"] == "GET"
            path, query, body = t["path"], dict(extra if read else {}), dict({} if read else extra)
            for p in t["params"]:
                val = args.get(p["name"])
                if val in (None, ""):
                    if p["required"]:
                        raise ToolError(f"{p['name']} is required.")
                    continue
                if p["in"] == "path":
                    # A value must stay one step of the path, or it could turn
                    # this into another call.
                    if str(val) in (".", "..") or not read and re.search(r"[/\\%\x00-\x1f]", str(val)) and not t.get("ask"):
                        raise ToolError(f"{p['name']} has characters that don't belong in it.")
                    path = path.replace("{" + p["name"] + "}", urllib.parse.quote(str(val), safe=""))
                elif p["in"] == "body":
                    body[p["name"]] = val
                else:
                    query[p["name"]] = val
            return self.run(t, path, query, None if read else body, args)
        raise ToolError(f"Unknown tool {name}.")

    def run(self, tool: dict, path: str, query: dict, body, args: dict) -> str:
        self.ok(tool.get("ask", ""), tool.get("money", False))
        return self.send(tool["method"], path, query, body)

    def check(self) -> str:
        self.get(self.check_path())
        return f"{self.title} accepted the credentials."


def whole(value, name: str, least: int = 1) -> int:
    try:
        n = int(str(value).strip())
    except ValueError:
        n = least - 1
    if n < least:
        raise ToolError(f"{name} must be a whole number of at least {least}.")
    return n


def dollars(value, name: str) -> float:
    try:
        n = round(float(value or 0), 2)
    except (TypeError, ValueError):
        n = -1
    if not 0 <= n <= 1_000_000:
        raise ToolError(f"{name} must be a dollar amount.")
    return n


def rows(value) -> list:
    return [v for v in value if isinstance(v, dict)] if isinstance(value, list) else []


def one_of(value, choices, name: str) -> str:
    """The choice that was meant, whatever its case and punctuation."""
    def bare(s):
        return re.sub(r"[^a-z0-9]", "", str(s or "").lower())
    for choice in choices:
        if bare(choice) == bare(value):
            return choice
    raise ToolError(f"{name} must be one of: {'; '.join(choices)}.")


def plain_path(path: str) -> str:
    return path.rstrip("/").lower() or "/"


def path_kind(path: str) -> str:
    """A path without its IDs, such as /orders/{id}/cancel.json."""
    return "/".join("{id}" if re.search(r"[\d%]", part) and not re.fullmatch(r"v\d+", part) else part for part in plain_path(path).split("/"))


def turned_down(status: int, message: str) -> ToolError:
    """Why a sign-in didn't work: the key is wrong, or the service is down."""
    return Refused(message) if status in (200, 400, 401, 403, 404) else ToolError(f"The sign-in didn't work (HTTP {status}). Try again shortly.")


def need(creds: dict, *keys) -> list:
    vals = [str(creds.get(k, "")).strip() for k in keys]
    if not all(vals):
        raise ToolError("Credentials are missing. Connect this service again in Integrations.")
    return vals


class Bearer(Adapter):
    key = "token"
    header = "Authorization"
    prefix = "Bearer "

    def auth(self, headers, query, method, path):
        (tok,) = need(self.creds, self.key)
        headers[self.header] = self.prefix + tok


# --- fleet and field service

class RFMS(Adapter):
    id, title, base = "rfms", "RFMS", "https://api.rfms.online/v2"
    number = B("number", "Its number.", True)
    notes = (B("publicNotes", "On the customer's paperwork."), B("privateNotes", "For staff."), B("workOrderNotes", "For the crew."),
             B("lineNotes", '[{"id": line ID, "note": …}].', kind="array"))
    header = B("fields", 'What to change, such as {"poNumber": "12345", "estimatedDeliveryDate": "2026-12-01"}. Also jobNumber, salesperson1, salesperson2, adSource, userOrderTypeId, serviceTypeId, contractTypeId, timeSlot, isOccupied, phase, model, unit, tract, block and lot.', True, "object")
    path_allow = [p.replace("SEG", r"[A-Za-z0-9_\-.%]+") for p in (
        "/customer/SEG", "/customers", "/opportunities", "/opportunities/lastmodified", "/opportunities/SEG", "/opportunity/SEG",
        "/order", "/quote/SEG", "/order/SEG", "/quote/grossprofit/SEG", "/order/grossprofit/SEG", "/payments",
        "/orders/jobcosted", "/order/payments/SEG", "/attachment/SEG", "/estimate/SEG", "/product/get/productcodes",
        "/product/templates/SEG", "/product/etaggs", "/stores/SEG", "/suppliers", "/personnel", "/remark/types",
        "/job/SEG", "/order/jobs/SEG", "/jobs/SEG", "/statuses", "/crews", "/timeslots", "/job/tracklist",
        "/jobstatusids", "/jobtypes", "/order/history/SEG", "/report/terms", "/report/terms/SEG")]
    tools = [
        T("rfms_list_customers", "List RFMS customer values (customer types, entry types, tax statuses, stores).", "/customers"),
        T("rfms_get_customer", "Read one RFMS customer.", "/customer/{id}", P("id", "Customer ID.", "path", True)),
        T("rfms_get_order", "Read an RFMS order with its lines.", "/order/{number}", P("number", "Order number.", "path", True)),
        T("rfms_get_quote", "Read an RFMS quote.", "/quote/{number}", P("number", "Quote number.", "path", True)),
        T("rfms_order_payments", "List payments on an RFMS order.", "/order/payments/{number}", P("number", "Order number.", "path", True)),
        T("rfms_order_history", "Read an RFMS order's change history.", "/order/history/{number}", P("number", "Order number.", "path", True)),
        T("rfms_list_opportunities", "List open RFMS opportunities.", "/opportunities"),
        T("rfms_get_job", "Read an RFMS scheduled job.", "/job/{id}", P("id", "Job ID.", "path", True)),
        T("rfms_order_jobs", "List scheduled jobs for an RFMS order.", "/order/jobs/{number}", P("number", "Order number.", "path", True)),
        T("rfms_list_crews", "List RFMS installation crews.", "/crews"),
        T("rfms_list_statuses", "List RFMS order statuses.", "/statuses"),
        W("rfms_add_notes", "Add to an order's notes. Nothing already there is replaced.", "POST", "/order/notes", number, *notes, ask="Add these notes to this RFMS order?", money=True, switch=True),
        W("rfms_add_claim_notes", "Add to a claim's notes. Nothing already there is replaced.", "POST", "/claim/notes", number, *notes, ask="Add these notes to this RFMS claim?", money=True, switch=True),
        W("rfms_update_order", "Change header fields of an order. Lines, prices and notes stay.", "POST", "/order", number, header, ask="Change this RFMS order?", money=True, switch=True),
        W("rfms_update_quote", "Change header fields of a quote. Lines, prices and notes stay.", "POST", "/quote", number, header, ask="Change this RFMS quote?", money=True, switch=True),
        W("rfms_export_quote", "Turn a quote into an order.", "POST", "/quote/{number}/export", P("number", "Quote number.", "path", True), ask="Turn this RFMS quote into an order?", money=True, switch=True),
        W("rfms_set_job_status", "Set a Schedule Pro job's status.", "POST", "/job/status", B("jobId", "Job ID.", True, "integer"), B("status", "One of rfms_list_statuses.", True), ask="Change this RFMS job's status?", money=True, switch=True),
        W("rfms_set_job_notes", "Set a Schedule Pro job's notes. This replaces what is there.", "POST", "/job/notes", B("id", "Job ID.", True, "integer"), B("workOrderNotes", "New work order notes; this or workTicketNotes."), B("workTicketNotes", "New work ticket notes."), P("replace_existing", "true once your owner agreed to replace the notes already there.", "local", kind="boolean"), ask="Set these notes on this RFMS job?", money=True, switch=True),
        W("rfms_create_remark", "Add a dated remark to a customer, an order or a quote.", "POST", "/remark", B("id", "Customer ID, or the document's internal ID.", True, "integer"), B("entityType", "Customer, Header (an order) or Quote.", True), B("remarkType", "One of /remark/types, such as INFORMATION.", True), B("remark", "The remark.", True), B("isPublicRemark", "Seen beyond staff. Default false.", kind="boolean"), ask="Add this remark in RFMS?", money=True, switch=True),
        W("rfms_record_payment", "Record a payment the customer already made. It charges nobody, and RFMS can't undo it.", "POST", "/payment", B("documentNumber", "Order or quote number.", True), B("paymentMethod", "cash, check, creditcard or discount.", True), B("paymentAmount", "Dollars.", True, "number"), B("receiptAccountId", "Receipt account ID.", True, "integer"), B("approvalCode", "Check number or card approval code."), B("lastFour", "The card's last four digits."), B("paymentReference", "Reference."), ask="Record this payment in RFMS?", money=True, switch=True),
    ]
    session, message, wait = "", "", 60
    HEADER = ("poNumber", "jobNumber", "estimatedDeliveryDate", "salesperson1", "salesperson2", "adSource", "userOrderTypeId", "serviceTypeId",
              "contractTypeId", "timeSlot", "isOccupied", "phase", "model", "unit", "tract", "block", "lot")

    def login(self):
        sq, key = need(self.creds, "store_queue", "api_key")
        status, _, data = http("POST", self.base + "/session/begin",
                               {"Authorization": "Basic " + b64(f"{sq}:{key}"), "Accept": "application/json"})
        if status in (400, 401, 403):
            raise Refused("RFMS rejected the Store Queue or API key.")
        try:
            tok = str(json.loads(data).get("sessionToken", "")).strip()
        except (ValueError, AttributeError):
            tok = ""
        if status != 200 or not tok:
            raise ToolError(f"RFMS did not open a session (HTTP {status}).")
        self.session = self.remember(tok)

    def auth(self, headers, query, method, path):
        if not self.session:
            self.login()
        headers["Authorization"] = "Basic " + b64(f"{self.creds['store_queue']}:{self.session}")
        if self.message:
            headers["messageId"] = self.message

    def reauth(self):
        self.login()
        return True

    def send(self, method, path, query=None, body=None):
        """RFMS says in its answer when it refused, or when the store's own
        server still has to answer. A read asks again; a change never does."""
        self.message = ""
        for pause in (2, 4, 6, 8, 0):
            text = super().send(method, path, query, body)
            try:
                said = json.loads(text)
            except ValueError:
                said = None
            status = said.get("status") if isinstance(said, dict) else None
            if status == "failed":
                raise ToolError(f"RFMS said no: {text[:600]}")
            if status != "waiting":
                break
            if method != "GET":
                raise ToolError(f"The store's RFMS server hasn't answered yet. {UNSURE}")
            self.message = str(said.get("detail") or "").strip()
            if not self.message or not pause:
                raise ToolError("The store's RFMS server didn't answer in time. It may be offline; try again in a few minutes.")
            time.sleep(pause)
        self.message = ""
        return text

    def run(self, tool, path, query, body, args):
        name = tool["name"]
        if name.endswith("_notes") and name != "rfms_set_job_notes" and not any(body.get(k) for k in ("publicNotes", "privateNotes", "workOrderNotes", "lineNotes")):
            raise ToolError("Give at least one kind of note.")
        if name in ("rfms_update_order", "rfms_update_quote"):
            fields = args.get("fields") if isinstance(args.get("fields"), dict) else {}
            if not fields or set(fields) - set(self.HEADER):
                raise ToolError("fields can hold: " + ", ".join(self.HEADER) + ".")
            body = {"number": body["number"], **fields}
        elif name == "rfms_export_quote":
            body = None
        elif name == "rfms_set_job_status":
            known = json.loads(self.get("/statuses"))
            body["status"] = one_of(body["status"], [str(s).strip() for s in (known.get("activeStatuses") if isinstance(known, dict) else None) or []], "status")
        elif name == "rfms_set_job_notes":
            query.pop("replace_existing", None)
            kinds = [k for k in ("workOrderNotes", "workTicketNotes") if body.get(k)]
            if len(kinds) != 1:
                raise ToolError("Give workOrderNotes or workTicketNotes, one at a time.")
            job = json.loads(self.get(f"/job/{whole(body['id'], 'id')}"))
            job = job.get("result", job) if isinstance(job, dict) else {}
            job = job if isinstance(job, dict) else {}
            old = next((job[k] for k in (("workOrderNote", "workOrderNotes", "notes") if kinds[0] == "workOrderNotes" else ("workTicketNotes", "workTicketNote")) if job.get(k)), "")
            if str(old).strip() and args.get("replace_existing") is not True:
                raise ToolError(f"This job already has notes, which would be replaced: {str(old)[:2000]}\nKeep what should stay in the new text, or ask your owner and call again with replace_existing.")
        elif name == "rfms_create_remark":
            body["entityType"] = one_of(body["entityType"], ("Customer", "Header", "Quote"), "entityType")
            body.setdefault("isPublicRemark", False)
        elif name == "rfms_record_payment":
            body["paymentMethod"] = one_of(body["paymentMethod"], ("cash", "check", "creditcard", "discount"), "paymentMethod")
            body["paymentAmount"] = dollars(body["paymentAmount"], "paymentAmount")
            if not body["paymentAmount"]:
                raise ToolError("paymentAmount must be more than nothing.")
        return super().run(tool, path, query, body, args)


class Motive(Adapter):
    id, title, base = "motive", "Motive", "https://api.gomotive.com"
    tools = [
        T("motive_list_vehicles", "List Motive vehicles.", "/v1/vehicles", *PAGE),
        T("motive_list_drivers", "List Motive users; pass role=driver for drivers.", "/v1/users", P("role", "driver, admin or fleet_user."), P("status", "active or deactivated."), *PAGE),
        T("motive_vehicle_locations", "Current location of each Motive vehicle.", "/v1/vehicle_locations", *PAGE),
        T("motive_vehicle_location_history", "One vehicle's location history.", "/v2/vehicle_locations/{vehicle_id}", P("vehicle_id", "Vehicle ID.", "path", True), P("start_date", "YYYY-MM-DD."), P("end_date", "YYYY-MM-DD.")),
        T("motive_available_time", "Drivers' remaining hours of service.", "/v1/available_time", *PAGE),
        T("motive_hos_logs", "Hours-of-service logs.", "/v1/logs", P("start_date", "YYYY-MM-DD."), P("end_date", "YYYY-MM-DD."), *PAGE),
        T("motive_hos_violations", "Hours-of-service violations.", "/v1/hos_violations", P("start_date", "YYYY-MM-DD."), P("end_date", "YYYY-MM-DD."), *PAGE),
        T("motive_fault_codes", "Vehicle fault codes.", "/v1/fault_codes", *PAGE),
        T("motive_idle_events", "Idle events.", "/v1/idle_events", P("start_date", "YYYY-MM-DD."), P("end_date", "YYYY-MM-DD."), *PAGE),
        T("motive_inspection_reports", "Driver vehicle inspection reports.", "/v1/inspection_reports", *PAGE),
        T("motive_fuel_purchases", "Fuel purchases.", "/v1/fuel_purchases", *PAGE),
        W("motive_send_message", "Send a text to drivers in the Motive Driver app. It comes from the fleet's admin account.", "POST", "/v1/messages", B("driver_ids", "User IDs of 1 to 25 drivers.", True, "array"), B("body", "The message, up to 2000 characters.", True), ask="Send this message to your drivers in Motive?", money=True, switch=True),
    ]

    def auth(self, headers, query, method, path):
        (key,) = need(self.creds, "api_key")
        headers["X-API-Key"] = key

    def check_path(self):
        return "/v1/companies"

    def run(self, tool, path, query, body, args):
        if tool["name"] != "motive_send_message":
            return super().run(tool, path, query, body, args)
        ids, text = args["driver_ids"], str(args["body"]).strip()
        ids = list(dict.fromkeys(whole(i, "Each driver ID") for i in (ids if isinstance(ids, list) else [ids])))
        if not 0 < len(ids) <= 25 or not 0 < len(text) <= 2000:
            raise ToolError("Give 1 to 25 driver IDs and a message of up to 2000 characters.")
        self.ok(tool["ask"], True)
        sent, left, late = [], list(ids), time.time() + 240
        while left and time.time() < late:
            try:
                said = json.loads(self.send("POST", path, {"recipient_id": left[0], "body": text}))
                if said.get("success") is not True and not (isinstance(said.get("message"), dict) and said["message"].get("id")):
                    raise ToolError(f"Motive didn't confirm it. {UNSURE}" if said.get("success") is None else "Motive couldn't deliver it.")
            except ToolError as e:
                if isinstance(e, Refused) and not sent:
                    raise
                return json.dumps({"sent": sent, "failed": {"driver_id": left[0], "why": self.scrub(str(e))}, "not_sent": left[1:]})
            sent.append(left.pop(0))
        return json.dumps({"sent": sent, "not_sent": left})


class Samsara(Bearer):
    id, title = "samsara", "Samsara"
    key = "token"
    tools = [
        T("samsara_list_vehicles", "List Samsara vehicles.", "/fleet/vehicles", P("limit", "Max results.", kind="integer"), P("after", "Pagination cursor.")),
        T("samsara_list_drivers", "List Samsara drivers.", "/fleet/drivers", P("driverActivationStatus", "active or deactivated."), P("after", "Pagination cursor.")),
        T("samsara_vehicle_stats", "Latest vehicle stats, e.g. types=gps,engineStates,fuelPercents.", "/fleet/vehicles/stats", P("types", "Comma-separated stat types.", required=True), P("after", "Pagination cursor.")),
        T("samsara_location_history", "Vehicle location history.", "/fleet/vehicles/locations/history", P("startTime", "RFC 3339.", required=True), P("endTime", "RFC 3339.", required=True), P("vehicleIds", "Comma-separated IDs.")),
        T("samsara_hos_clocks", "Drivers' hours-of-service clocks.", "/fleet/hos/clocks", P("after", "Pagination cursor.")),
        T("samsara_hos_violations", "Hours-of-service violations.", "/fleet/hos/violations", P("startTime", "RFC 3339."), P("endTime", "RFC 3339.")),
        T("samsara_list_routes", "Dispatch routes.", "/fleet/routes", P("startTime", "RFC 3339.", required=True), P("endTime", "RFC 3339.", required=True)),
        T("samsara_list_tags", "Organization tags.", "/tags"),
    ]

    def base_url(self):
        return {"eu": "https://api.eu.samsara.com", "ca": "https://api.ca.samsara.com"}.get(self.creds.get("region", "us"), "https://api.samsara.com")

    def public_base(self):
        return self.base_url()

    def check_path(self):
        return "/me"


class Fullbay(Adapter):
    id, title, base = "fullbay", "Fullbay", "https://app.fullbay.com/services"
    api_get = False
    ENDPOINTS = ("getInvoices", "getCustomerPayments", "getCounterSales", "getVendorBills", "getVendorCredits",
                 "getCustomerCredits", "getAdjustments", "getCustomerUnit")
    tools = [
        T("fullbay_get_invoices", "Invoices for a date range (at most 7 days).", "/getInvoices.php", P("startDate", "YYYY-MM-DD.", required=True), P("endDate", "YYYY-MM-DD.", required=True)),
        T("fullbay_get_customer_payments", "Customer payments for a date range (at most 7 days).", "/getCustomerPayments.php", P("startDate", "YYYY-MM-DD.", required=True), P("endDate", "YYYY-MM-DD.", required=True)),
        T("fullbay_get_counter_sales", "Counter sales for a date range (at most 7 days).", "/getCounterSales.php", P("startDate", "YYYY-MM-DD.", required=True), P("endDate", "YYYY-MM-DD.", required=True)),
        T("fullbay_get_vendor_bills", "Vendor bills for a date range (at most 7 days).", "/getVendorBills.php", P("startDate", "YYYY-MM-DD.", required=True), P("endDate", "YYYY-MM-DD.", required=True)),
        T("fullbay_get_customer_unit", "One customer unit by ID.", "/getCustomerUnit.php", P("customerUnitId", "Customer unit ID.", required=True)),
    ]
    ip = ""

    def public_ip(self):
        if not self.ip:
            for url in ("https://api4.ipify.org/", "https://checkip.amazonaws.com/"):
                try:
                    status, _, data = http("GET", url, timeout=10)
                    cand = data.decode().strip()
                    if status == 200 and ipaddress.ip_address(cand).version == 4:
                        self.ip = cand
                        break
                except (ToolError, ValueError):
                    continue
        if not self.ip:
            raise ToolError("Could not work out this machine's public IPv4 address, which Fullbay's token needs.")
        return self.ip

    def tokens(self):
        (key,) = need(self.creds, "api_key")
        now = _dt.datetime.now(_dt.timezone.utc)
        days = []
        for off in (-6, 0, -5):  # Fullbay's day may be US Central or UTC
            d = (now + _dt.timedelta(hours=off)).strftime("%Y-%m-%d")
            if d not in days:
                days.append(d)
        return [self.remember(hashlib.sha1((key + d + self.public_ip()).encode()).hexdigest()) for d in days]

    def request(self, path, query=None, retry=True, method="GET", body=None):
        (key,) = need(self.creds, "api_key")
        last = (0, b"")
        for tok in self.tokens():
            q = {k: v for k, v in (query or {}).items() if v not in (None, "")}
            q.update({"key": key, "token": tok})
            status, _, data = http("GET", self.base + path + "?" + urllib.parse.urlencode(q))
            last = (status, data)
            if status == 200 and b'"status":"FAIL"' not in data.replace(b" ", b""):
                return last
        return last

    def check(self):
        today = _dt.date.today().isoformat()
        self.get("/getInvoices.php", {"startDate": today, "endDate": today})
        return "Fullbay accepted the key from this machine's IP address."


class Kitchen(Bearer):
    id, title = "kitchen", "Kitchen"
    key = "token"
    user_host = True
    tools = [
        T("kitchen_list_conversations", "List Kitchen client conversations.", "/conversations", P("state", "active or archived."), P("title", "Title filter."), *PAGE),
        T("kitchen_get_conversation", "Read one Kitchen conversation.", "/conversations/{id}", P("id", "Conversation ID.", "path", True)),
        T("kitchen_list_messages", "Messages in a Kitchen conversation.", "/conversations/{id}/messages", P("id", "Conversation ID.", "path", True), *PAGE),
        W("kitchen_add_note", "Leave a draft reply or a note for the team on a Kitchen conversation. Clients never see it; your owner sends the reply from Kitchen.", "POST", "/conversations/{id}/notes", P("id", "Conversation ID.", "path", True), B("content", "The note.", True), B("format", "text (default) or html.")),
        T("kitchen_list_notes", "Internal notes in a Kitchen conversation.", "/conversations/{id}/notes", P("id", "Conversation ID.", "path", True), *PAGE),
        T("kitchen_list_clients", "List Kitchen clients.", "/clients", P("name", "Name filter."), P("email", "Email filter."), *PAGE),
        T("kitchen_list_members", "List Kitchen team members.", "/members", *PAGE),
        T("kitchen_list_folders", "List Kitchen folders.", "/folders", *PAGE),
        T("kitchen_list_boards", "List Kitchen boards.", "/boards", *PAGE),
        T("kitchen_list_board_tasks", "Tasks on a Kitchen board.", "/boards/{id}/tasks", P("id", "Board ID.", "path", True), *PAGE),
    ]

    def base_url(self):
        (url,) = need(self.creds, "url")
        return url.rstrip("/") + "/api"

    def public_base(self):
        return "https://<workspace>.kitchen.co/api"


class Toast(Adapter):
    id, title, base = "toast", "Toast", "https://ws-api.toasttab.com"
    path_deny = [r"^/authentication"]
    place = ""
    tools = [
        T("toast_get_restaurant", "The restaurant's profile and settings.", "/restaurants/v1/restaurants/{guid}"),
        T("toast_orders_bulk", "Orders for a business date.", "/orders/v2/ordersBulk", P("businessDate", "yyyymmdd.", required=True), P("page", "Page.", kind="integer"), P("pageSize", "Up to 100.", kind="integer")),
        T("toast_get_order", "One order.", "/orders/v2/orders/{order_guid}", P("order_guid", "Order GUID.", "path", True)),
        T("toast_time_entries", "Labor time entries for a business date.", "/labor/v1/timeEntries", P("businessDate", "yyyymmdd.", required=True)),
        T("toast_shifts", "Scheduled shifts.", "/labor/v1/shifts", P("startDate", "ISO 8601.", required=True), P("endDate", "ISO 8601.", required=True)),
        T("toast_employees", "Employees.", "/labor/v1/employees"),
        T("toast_jobs", "Labor jobs.", "/labor/v1/jobs"),
        T("toast_menus", "Published menus.", "/menus/v2/menus"),
        T("toast_dining_options", "Dining options.", "/config/v2/diningOptions"),
    ]
    token = ""

    def login(self):
        cid, secret = need(self.creds, "client_id", "client_secret")
        body = json.dumps({"clientId": cid, "clientSecret": secret, "userAccessType": "TOAST_MACHINE_CLIENT"}).encode()
        status, _, data = http("POST", self.base_url() + "/authentication/v1/authentication/login",
                               {"Content-Type": "application/json", "Accept": "application/json"}, body)
        if status in (400, 401, 403):
            raise Refused("Toast rejected the client ID or secret.")
        try:
            tok = json.loads(data)["token"]["accessToken"]
        except (ValueError, KeyError, TypeError):
            tok = ""
        if status != 200 or not tok:
            raise ToolError(f"Toast sign-in failed (HTTP {status}).")
        self.token = self.remember(tok)

    def auth(self, headers, query, method, path):
        if not self.token:
            self.login()
        headers["Authorization"] = "Bearer " + self.token
        headers["Toast-Restaurant-External-ID"] = self.place

    def reauth(self):
        self.login()
        return True

    def base_url(self):
        return self.creds.get("api_url") or self.base

    def places(self) -> list:
        return self.creds.get("restaurant_guid", "").split()

    def tool_list(self):
        out = super().tool_list()
        if len(self.places()) > 1:
            for t in out:
                t["inputSchema"]["properties"]["location"] = {"type": "string", "description": "The location's GUID: " + ", ".join(self.places()) + "."}
                t["inputSchema"]["required"].append("location")
        return out

    def call(self, name, args):
        args = args if isinstance(args, dict) else {}
        need(self.creds, "restaurant_guid")
        places = self.places()
        asked = str(args.get("location") or (places[0] if len(places) == 1 else "")).strip()
        self.place = next((p for p in places if p.lower() == asked.lower()), "")
        if not self.place:
            raise ToolError("Say which location in location. This key reaches: " + ", ".join(places) + ".")
        if name == "toast_get_restaurant":
            return self.get(f"/restaurants/v1/restaurants/{urllib.parse.quote(self.place, safe='')}")
        return super().call(name, args)

    def check(self):
        for place in self.places():
            try:
                self.call("toast_get_restaurant", {"location": place})
            except Refused:
                raise
            except ToolError as e:
                raise ToolError(f"Location {place}: {e}") from None
        return "Toast signed in and opened the restaurant."


class Walmart(Adapter):
    id, title, base = "walmart", "Walmart Marketplace", "https://marketplace.walmartapis.com"
    CANCEL = ("CUSTOMER_REQUESTED_SELLER_TO_CANCEL", "SELLER_CANCEL_OUT_OF_STOCK", "SELLER_CANCEL_PRICING_ERROR",
              "SELLER_CANCEL_ADDRESS_NOT_SERVICEABLE", "SELLER_CANCEL_FRAUD_STOP_SHIPMENT")
    REFUND = ("BillingError", "TaxExemptCustomer", "ItemNotAsAdvertised", "IncorrectItemReceived", "CancelledYetShipped", "ItemNotReceivedByCustomer",
              "IncorrectShippingPrice", "DamagedItem", "DefectiveItem", "CustomerChangedMind", "CustomerReceivedItemLate", "Missing Parts / Instructions",
              "Finance -> Goodwill", "Finance -> Rollback", "Buyer canceled", "Customer returned item", "General adjustment", "Merchandise not received",
              "Quality -> Missing Parts / Instructions", "Shipping & Delivery -> Damaged", "Shipping & Delivery -> Shipping Price Discrepancy", "Others")
    CARRIERS = ("UPS", "USPS", "FedEx", "OnTrac", "DHL", "DHL Ecommerce - US", "LS", "UDS", "UPSMI", "FDX", "FEDEXSP", "LSO", "GLS", "AxleHire",
                "Better Trucks", "Canada Post", "Royal Mail", "China Post", "Japan Post", "India Post", "YunExpress", "Yanwen", "4PX", "SF Express",
                "Asendia", "ePost Global", "Landmark Global", "OSM Worldwide", "Sendle", "ESTES", "SAIA", "RL Carriers", "XPO Logistics", "TForce Freight",
                "ABF Freight System", "Roadrunner Freight", "Yellow Freight Sys", "PILOT", "CEVA", "RXO")
    METHODS = ("Standard", "Express", "OneDay", "Freight", "WhiteGlove", "Value")
    po = P("purchaseOrderId", "Purchase order ID.", "path", True)
    lines = B("lines", 'Only some lines: [{"line_number": "1", "quantity": 1}]. Without it, every unit that is left.', kind="array")
    path_allow = [r"/v3/(?!token)[A-Za-z0-9/_\-.%]+"]
    tools = [
        T("walmart_list_orders", "Seller orders.", "/v3/orders", P("createdStartDate", "ISO date."), P("status", "Created, Acknowledged, Shipped, Delivered or Cancelled."), P("limit", "Max results.", kind="integer"), P("nextCursor", "Cursor from the previous page.")),
        T("walmart_released_orders", "Released orders awaiting acknowledgement.", "/v3/orders/released", P("limit", "Max results.", kind="integer")),
        T("walmart_get_order", "One order.", "/v3/orders/{purchaseOrderId}", P("purchaseOrderId", "Purchase order ID.", "path", True)),
        T("walmart_list_items", "Catalog items.", "/v3/items", P("limit", "Max results.", kind="integer"), P("offset", "Offset.", kind="integer"), P("sku", "SKU filter.")),
        T("walmart_get_inventory", "Inventory for one SKU.", "/v3/inventory", P("sku", "SKU.", required=True)),
        T("walmart_list_returns", "Returns.", "/v3/returns", P("returnCreationStartDate", "ISO date."), P("limit", "Max results.", kind="integer")),
        T("walmart_partner_profile", "Seller partner profile.", "/v3/settings/partnerprofile"),
        W("walmart_acknowledge_order", "Tell Walmart the seller will ship a new order.", "POST", "/v3/orders/{purchaseOrderId}/acknowledge", po, ask="Acknowledge this Walmart order?", money=True, switch=True),
        W("walmart_ship_order", "Mark an acknowledged order, or some of its lines, shipped. This charges the customer and sends them the tracking.", "POST", "/v3/orders/{purchaseOrderId}/shipping", po,
          B("carrier", "As Walmart names it, such as UPS, USPS, FedEx, DHL or OnTrac. Any other needs tracking_url.", True), B("tracking_number", "Tracking number.", True), B("tracking_url", "Tracking page."),
          B("method_code", "Standard, Express, OneDay, Freight, WhiteGlove or Value. Default: the order's own."), lines, ask="Mark this Walmart order shipped? The customer is charged and told.", money=True, switch=True),
        W("walmart_cancel_order", "Cancel an order, or some of its lines, before they ship.", "POST", "/v3/orders/{purchaseOrderId}/cancel", po, B("reason", "The true one of: " + ", ".join(CANCEL) + ".", True), lines,
          ask="Cancel this on the Walmart order? The customer is told.", money=True, switch=True),
        W("walmart_refund_order", "Refund shipped lines of an order the seller ships, in full or in part. Tax follows. Walmart pays every refund it accepts, so look at the order before trying again.", "POST", "/v3/orders/{purchaseOrderId}/refund", po,
          B("reason", "One of: " + "; ".join(REFUND) + ".", True), B("lines", '[{"line_number": "1", "full": true}] or [{"line_number": "1", "product": 5.00, "shipping": 0}], in dollars.', True, "array"), B("comments", "A note, up to 200 characters."), ask="Refund this?", money=True, switch=True),
        W("walmart_refund_return", "Refund a return by quantity. Walmart works out the money.", "POST", "/v3/returns/{returnOrderId}/refund", P("returnOrderId", "Return order ID (RMA).", "path", True), lines, ask="Refund this Walmart return?", money=True, switch=True),
    ]
    token, wait = "", 60

    def login(self):
        cid, secret = need(self.creds, "client_id", "client_secret")
        status, _, data = http("POST", self.base + "/v3/token", {
            "Authorization": "Basic " + b64(f"{cid}:{secret}"), "WM_SVC.NAME": "Walmart Marketplace",
            "WM_QOS.CORRELATION_ID": str(uuid.uuid4()), "Content-Type": "application/x-www-form-urlencoded",
            "Accept": "application/json"}, b"grant_type=client_credentials")
        if status in (400, 401, 403):
            raise Refused("Walmart rejected the Client ID or Client Secret.")
        try:
            tok = json.loads(data)["access_token"]
        except (ValueError, KeyError, TypeError):
            tok = ""
        if status != 200 or not tok:
            raise ToolError(f"Walmart sign-in failed (HTTP {status}).")
        self.token = self.remember(tok)

    def auth(self, headers, query, method, path):
        if not self.token:
            self.login()
        headers.update({"WM_SEC.ACCESS_TOKEN": self.token, "WM_SVC.NAME": "Walmart Marketplace",
                        "WM_QOS.CORRELATION_ID": str(uuid.uuid4())})

    def reauth(self):
        self.login()
        return True

    def check(self):
        self.login()
        return "Walmart issued an access token for these credentials."

    def order(self, po) -> dict:
        found = json.loads(self.fetch("/v3/orders/" + urllib.parse.quote(str(po), safe="")))
        found = found.get("order", found)
        if (found.get("shipNode") or {}).get("type") == "WFSFulfilled":
            raise ToolError("Walmart ships this order itself (WFS), so it is handled in Seller Center. Nothing was sent.")
        return found

    def fetch(self, path, query=None) -> str:
        """A whole answer: what the agent reads may be cut short."""
        status, data = self.request(path, query)
        if status != 200:
            self.get(path, query)  # says what is wrong
        return data.decode("utf-8", "replace")

    @staticmethod
    def facts(line) -> dict:
        """What a line still has to ship, and what is left to refund on it."""
        units, money, back, names, currency = {}, {}, {}, {}, "USD"
        for s in rows((line.get("orderLineStatuses") or {}).get("orderLineStatus")):
            units[s.get("status")] = units.get(s.get("status"), 0) + int(float((s.get("statusQuantity") or {}).get("amount") or 0))

        def add(to, charge, sign):
            kind = "shipping" if str(charge.get("chargeType")).upper() == "SHIPPING" else "product"
            tax = charge.get("tax") or {}
            other = charge.get("taxAndOtherFees") or {}
            due = tax.get("taxAmount") or other.get("taxAndOtherFeesAmount") or other.get("taxAmount") or {}
            to[kind] = to.get(kind, 0) + sign * float((charge.get("chargeAmount") or {}).get("amount") or 0)
            to[kind + "_tax"] = to.get(kind + "_tax", 0) + sign * float(due.get("amount") or 0)
            return kind, tax.get("taxName"), (charge.get("chargeAmount") or {}).get("currency")
        for c in rows((line.get("charges") or {}).get("charge")):
            kind, name, paid = add(money, c, 1)
            names[kind], currency = name or names.get(kind), paid or currency
        given = line.get("refund")
        for g in rows(given if isinstance(given, list) else [given]):
            for r in rows((g.get("refundCharges") or {}).get("refundCharge")):
                add(back, r.get("charge") or {}, -1)
        total = float((line.get("orderLineQuantity") or {}).get("amount") or 0)
        shipped = sum(units.get(k, 0) for k in ("Shipped", "Delivered", "Refund"))
        share = min(1, shipped / total) if total else 1  # only what shipped was charged
        left = {k: max(0, round(money.get(k, 0) * share - abs(back.get(k, 0)), 2)) for k in ("product", "shipping", "product_tax", "shipping_tax")}
        return {"number": str(line.get("lineNumber")), "units": units, "shipped": shipped, "left": left, "names": names, "currency": currency}

    def picks(self, wanted, have: dict, word: str) -> list:
        """(line, quantity) pairs: the lines asked for, or everything left."""
        if not wanted:
            out = [(n, q) for n, q in have.items() if q > 0]
        else:
            out = []
            for w in rows(wanted):
                n = str(w.get("line_number", "")).strip()
                q = whole(w["quantity"], "quantity") if w.get("quantity") else have.get(n, 0)
                if n not in have or n in dict(out) or not 0 < q <= have[n]:
                    raise ToolError(f"Line {n} can't be {word} like that. What is left: {json.dumps(have)}. Nothing was sent.")
                out.append((n, q))
        if not out:
            raise ToolError(f"Nothing here can be {word}. Nothing was sent.")
        return out

    def run(self, tool, path, query, body, args):
        name, ask = tool["name"], tool.get("ask", "")
        if not ask:
            return super().run(tool, path, query, body, args)
        if name == "walmart_refund_return":
            return self.refund_return(path, ask, args)
        order = self.order(args["purchaseOrderId"])
        lines = {f["number"]: f for f in map(self.facts, rows((order.get("orderLines") or {}).get("orderLine")))}

        def each(pairs, status):
            return {"orderLines": {"orderLine": [dict({"lineNumber": n}, **({"sellerOrderId": str(args["purchaseOrderId"])[:30]} if status["status"] == "Shipped" else {}),
                    orderLineStatuses={"orderLineStatus": [{**status, "statusQuantity": {"unitOfMeasurement": "EACH", "amount": str(q)}}]}) for n, q in pairs]}}

        if name == "walmart_acknowledge_order":
            if not any(f["units"].get("Created") for f in lines.values()):
                raise ToolError("Nothing on this order is waiting to be acknowledged. Nothing was sent.")
            body = {}
        elif name == "walmart_ship_order":
            if not any(f["units"].get("Acknowledged") for f in lines.values()) and any(f["units"].get("Created") for f in lines.values()):
                raise ToolError("Acknowledge this order first. Nothing was sent.")
            pairs = self.picks(args.get("lines"), {n: f["units"].get("Acknowledged", 0) for n, f in lines.items()}, "shipped")
            url = str(args.get("tracking_url") or "").strip()
            try:
                carrier = {"carrier": one_of(args["carrier"], self.CARRIERS, "carrier")}
            except ToolError:
                if not re.match(r"https?://\S+$", url):
                    raise ToolError("Walmart doesn't list this carrier. Use its exact name, or give tracking_url too.") from None
                carrier = {"otherCarrier": str(args["carrier"])[:50]}
            own = (order.get("shippingInfo") or {}).get("methodCode")
            info = {"shipDateTime": int(time.time() * 1000), "carrierName": carrier, "trackingNumber": str(args["tracking_number"]).strip()[:60],
                    "methodCode": one_of(args.get("method_code") or (own if own in self.METHODS else "Standard"), self.METHODS, "method_code")}
            body = {"orderShipment": each(pairs, {"status": "Shipped", "trackingInfo": {**info, **({"trackingURL": url} if url else {})}})}
        elif name == "walmart_cancel_order":
            reason = one_of(args["reason"], self.CANCEL, "reason")
            pairs = self.picks(args.get("lines"), {n: f["units"].get("Created", 0) + f["units"].get("Acknowledged", 0) for n, f in lines.items()}, "cancelled")
            body = {"orderCancellation": each(pairs, {"status": "Cancelled", "cancellationReason": reason})}
        else:
            body, total = self.refund(order, lines, args)
            ask = f"Refund ${total:.2f} on this Walmart order?"
        self.ok(ask, True)
        return self.send("POST", path, None, body)

    def refund(self, order, lines, args) -> tuple:
        reason, out, total, seen = one_of(args["reason"], self.REFUND, "reason"), [], 0, set()
        for w in rows(args["lines"]):
            n = str(w.get("line_number", "")).strip()
            if n not in lines or n in seen or not lines[n]["shipped"]:
                raise ToolError(f"Line {n} isn't a shipped line of this order, or is named twice. Nothing was sent.")
            seen.add(n)
            left, currency, charges = lines[n]["left"], lines[n]["currency"], []
            for kind, type_, label in (("product", "PRODUCT", "ItemPrice"), ("shipping", "SHIPPING", "Shipping")):
                amount = left[kind] if w.get("full") is True else dollars(w.get(kind), kind)
                if amount > left[kind]:
                    raise ToolError(f"Line {n} has ${left[kind]:.2f} of {kind} left to refund. Nothing was sent.")
                if not amount:
                    continue
                tax = round(left[kind + "_tax"] * amount / left[kind], 2)
                charge = {"chargeType": type_, "chargeName": label, "chargeAmount": {"currency": currency, "amount": -amount}}
                if tax:
                    charge["tax"] = {"taxName": lines[n]["names"].get(kind) or ("Shipping Tax" if kind == "shipping" else "Item Price Tax"),
                                     "taxAmount": {"currency": currency, "amount": -tax}}
                charges.append({"refundReason": reason, "charge": charge})
                total += amount + tax
            if not charges:
                raise ToolError(f"There is nothing to refund on line {n}. Give full, product or shipping. Nothing was sent.")
            note = {"refundComments": str(args["comments"])[:200]} if args.get("comments") else {}
            out.append({"lineNumber": n, "isFullRefund": False, "refunds": {"refund": [{**note, "refundCharges": {"refundCharge": charges}}]}})
        if not out:
            raise ToolError('lines must be a list such as [{"line_number": "1", "full": true}].')
        return {"orderRefund": {"purchaseOrderId": order.get("purchaseOrderId"), "orderLines": {"orderLine": out}}}, total

    def refund_return(self, path, ask, args) -> str:
        rma = str(args["returnOrderId"]).strip()
        page = json.loads(self.fetch("/v3/returns", {"returnOrderId": rma, "isWFSEnabled": "N"}))
        found = next((r for r in rows(page.get("returnOrders")) if str(r.get("returnOrderId")) == rma), None)
        if not found:
            raise ToolError("The seller has no return with this ID. Walmart refunds WFS returns itself.")
        left = {str(l.get("returnOrderLineNumber")): int(float((l.get("quantity") or {}).get("measurementValue") or 0) - float(l.get("refundedQty") or 0))
                for l in rows(found.get("returnOrderLines"))}
        pairs = self.picks(args.get("lines"), left, "refunded")
        self.ok(ask, True)
        return self.send("POST", path, None, {"customerOrderId": found.get("customerOrderId"), "refundLines": [
            {"returnOrderLineNumber": int(n), "quantity": {"unitOfMeasure": "EA", "measurementValue": q}} for n, q in pairs]})


class WooCommerce(Adapter):
    id, title = "woocommerce", "WooCommerce"
    user_host = True
    tools = [
        T("woocommerce_list_orders", "Store orders.", "/orders", P("status", "Order status."), P("after", "ISO 8601."), P("before", "ISO 8601."), P("search", "Search text."), *PAGE),
        T("woocommerce_get_order", "One order.", "/orders/{id}", P("id", "Order ID.", "path", True)),
        T("woocommerce_list_products", "Products.", "/products", P("search", "Search text."), P("status", "Product status."), *PAGE),
        T("woocommerce_get_product", "One product.", "/products/{id}", P("id", "Product ID.", "path", True)),
        T("woocommerce_list_customers", "Customers.", "/customers", P("search", "Search text."), *PAGE),
        T("woocommerce_sales_report", "Sales totals.", "/reports/sales", P("period", "week, month, last_month or year."), P("date_min", "YYYY-MM-DD."), P("date_max", "YYYY-MM-DD.")),
        T("woocommerce_list_coupons", "Coupons.", "/coupons", *PAGE),
    ]
    query_auth = False

    def base_url(self):
        (url,) = need(self.creds, "url")
        return url.rstrip("/") + "/wp-json/wc/v3"

    def public_base(self):
        return "https://<store>/wp-json/wc/v3"

    def auth(self, headers, query, method, path):
        key, secret = need(self.creds, "consumer_key", "consumer_secret")
        if self.query_auth:
            query.update({"consumer_key": key, "consumer_secret": secret})
        else:
            headers["Authorization"] = "Basic " + b64(f"{key}:{secret}")

    def reauth(self):
        if self.query_auth:
            return False
        self.query_auth = True  # some hosts strip the Authorization header
        return True

    def check_path(self):
        return "/orders"


class Veloce(Adapter):
    id, title, base = "veloce", "Veloce", "https://api.posveloce.com"
    tools = [
        T("veloce_list_locations", "Locations.", "/locations"),
        T("veloce_sales_products", "Product sales; pass from/to and locationId in params.", "/sales/products"),
        T("veloce_sales_departments", "Department sales.", "/sales/departments"),
        T("veloce_sales_tender_types", "Sales by tender type.", "/sales/tenderTypes"),
        T("veloce_sales_discounts", "Discounts.", "/sales/discounts"),
        T("veloce_sales_taxes", "Taxes.", "/sales/taxes"),
        T("veloce_refunds", "Refund transactions.", "/transactions/refunds"),
        T("veloce_voids", "Void transactions.", "/transactions/voids"),
    ]
    token = ""

    def login(self):
        email, pw = need(self.creds, "email", "password")
        status, _, data = http("POST", self.base + "/users/authenticate",
                               {"Content-Type": "application/json", "Accept": "application/json"},
                               json.dumps({"email": email, "password": pw}).encode())
        try:
            body = json.loads(data)
            tok = str(body.get("token", "")).strip() if body.get("enabled", True) is not False else ""
        except (ValueError, AttributeError):
            tok = ""
        if status in (400, 401, 403, 404) or not tok:
            raise turned_down(status, "Veloce rejected the email or password.")
        self.token = self.remember(tok)

    def auth(self, headers, query, method, path):
        if not self.token:
            self.login()
        headers["Authorization"] = "Bearer " + self.token

    def reauth(self):
        self.login()
        return True


class Kalshi(Adapter):
    id, title, base = "kalshi", "Kalshi", "https://external-api.kalshi.com"
    PREFIX = "/trade-api/v2"
    tools = [
        T("kalshi_exchange_status", "Exchange status.", "/exchange/status"),
        T("kalshi_get_balance", "Portfolio balance (cents).", "/portfolio/balance"),
        T("kalshi_get_positions", "Open positions.", "/portfolio/positions", P("ticker", "Market ticker."), P("settlement_status", "unsettled or settled."), P("cursor", "Cursor.")),
        T("kalshi_list_orders", "Your orders.", "/portfolio/orders", P("status", "resting, canceled or executed."), P("ticker", "Market ticker."), P("cursor", "Cursor.")),
        T("kalshi_list_fills", "Your fills.", "/portfolio/fills", P("ticker", "Market ticker."), P("cursor", "Cursor.")),
        T("kalshi_list_markets", "Markets.", "/markets", P("status", "open, closed or settled."), P("event_ticker", "Event ticker."), P("series_ticker", "Series ticker."), P("tickers", "Comma-separated tickers."), P("limit", "Max 1000.", kind="integer"), P("cursor", "Cursor.")),
        T("kalshi_get_market", "One market.", "/markets/{ticker}", P("ticker", "Market ticker.", "path", True)),
        T("kalshi_market_orderbook", "A market's order book.", "/markets/{ticker}/orderbook", P("ticker", "Market ticker.", "path", True)),
        T("kalshi_list_events", "Events.", "/events", P("status", "open, closed or settled."), P("series_ticker", "Series ticker."), P("cursor", "Cursor.")),
        W("kalshi_place_order", "Buy or sell contracts on Kalshi with your owner's money, at a limit price.", "POST", "/portfolio/events/orders", B("ticker", "Market ticker.", True), B("contract", "yes or no.", True), B("action", "buy or sell. A sale only closes contracts the owner holds.", True), B("count", "How many contracts.", True, "integer"), B("price", "Limit price per contract in dollars, 0.01 to 0.99.", True, "number"), B("time_in_force", "good_till_canceled (default), immediate_or_cancel or fill_or_kill."), ask="Place this Kalshi order?", money=True, switch=True),
        W("kalshi_cancel_order", "Cancel a resting Kalshi order.", "DELETE", "/portfolio/events/orders/{order_id}", P("order_id", "Order ID.", "path", True), P("market_ticker", "The order's market ticker.", required=True), ask="Cancel this Kalshi order?", money=True, switch=True),
        T("kalshi_market_trades", "Recent public trades.", "/markets/trades", P("ticker", "Market ticker."), P("limit", "Max results.", kind="integer")),
    ]
    _key = None

    def private_key(self):
        if self._key is None:
            _, pem = need(self.creds, "key_id", "private_key")
            try:
                from cryptography.hazmat.primitives import serialization  # type: ignore
            except ImportError:
                raise ToolError("Kalshi signing needs the Python cryptography package in this runtime.") from None
            try:
                self._key = serialization.load_pem_private_key(pem.encode(), password=None)
            except (ValueError, TypeError):
                raise ToolError("The saved Kalshi private key could not be read. Paste the PEM key Kalshi gave you.") from None
        return self._key

    def sign(self, ts, method, path):
        from cryptography.hazmat.primitives import hashes  # type: ignore
        from cryptography.hazmat.primitives.asymmetric import ed25519, padding, rsa  # type: ignore
        key, msg = self.private_key(), (ts + method + path).encode()
        if isinstance(key, ed25519.Ed25519PrivateKey):
            return base64.b64encode(key.sign(msg)).decode()
        if isinstance(key, rsa.RSAPrivateKey):
            sig = key.sign(msg, padding.PSS(mgf=padding.MGF1(hashes.SHA256()), salt_length=padding.PSS.DIGEST_LENGTH), hashes.SHA256())
            return base64.b64encode(sig).decode()
        raise ToolError("The Kalshi key is neither RSA nor Ed25519.")

    def base_url(self):
        return self.base + self.PREFIX

    def public_base(self):
        return self.base + self.PREFIX

    def auth(self, headers, query, method, path):
        (key_id,) = need(self.creds, "key_id")
        ts = str(int(time.time() * 1000))
        headers.update({"KALSHI-ACCESS-KEY": key_id, "KALSHI-ACCESS-TIMESTAMP": ts,
                        "KALSHI-ACCESS-SIGNATURE": self.sign(ts, method, self.PREFIX + path)})

    def check_path(self):
        return "/portfolio/balance"

    def most(self, count, price):
        """What a buy can cost: the contracts, and Kalshi's highest fee."""
        return round(count * price + math.ceil(7 * count * price * (1 - price) - 1e-9) / 100, 2)

    def run(self, tool, path, query, body, args):
        if tool["name"] == "kalshi_cancel_order" and not self.approved:
            raise NeedsOK(tool["ask"], True, cost=0)
        if tool["name"] != "kalshi_place_order":
            return super().run(tool, path, query, None, args)
        ticker, contract, action = (str(args[k]).strip() for k in ("ticker", "contract", "action"))
        contract, action = contract.lower(), action.lower()
        try:
            count, ticks = int(args["count"]), round(float(args["price"]) * 10_000)
        except (TypeError, ValueError):
            raise ToolError("count must be a whole number and price a dollar amount.") from None
        kind = str(args.get("time_in_force") or "good_till_canceled")
        if contract not in ("yes", "no") or action not in ("buy", "sell") or not 0 < count <= 100_000 or not 100 <= ticks <= 9_900 \
                or kind not in ("good_till_canceled", "immediate_or_cancel", "fill_or_kill"):
            raise ToolError("Nothing was sent: contract is yes or no, action is buy or sell, and price is between 0.01 and 0.99.")
        if action == "sell":
            kind = "immediate_or_cancel"  # the only kind Kalshi caps at what is held
        if not self.approved:
            raise NeedsOK(tool["ask"], True, cost=self.most(count, ticks / 10_000) if action == "buy" else 0)
        # Kalshi books every order on the Yes leg: buying No at p is selling Yes at 1 - p.
        order = {"ticker": ticker, "side": "bid" if (contract == "yes") == (action == "buy") else "ask", "count": f"{count}.00",
                 "price": f"{(ticks if contract == 'yes' else 10_000 - ticks) / 10_000:.4f}", "time_in_force": kind,
                 "self_trade_prevention_type": "taker_at_cross", "client_order_id": str(uuid.uuid4())}
        if action == "sell":
            order["reduce_only"] = True  # never opens a position on the other side
        elif kind == "good_till_canceled" and self.creds.get("trade_mode") == "auto":
            order["expiration_time"] = int(time.time()) + 86400  # so the server knows when it is over
        return self.send("POST", path, query, order)


class LetsBook(Bearer):
    id, title, base = "letsbook", "Let's Book", "https://api.letsbook.app"
    key = "api_key"
    tools = [
        T("letsbook_me", "The account and organisations this key opens.", "/me"),
        T("letsbook_list_docks", "Docks.", "/v1/docks"),
        T("letsbook_list_boat_models", "Boat models.", "/v1/boat-models"),
        T("letsbook_list_bookings", "Bookings; filter with params such as from, to or status.", "/v1/bookings", *PAGE),
        T("letsbook_get_booking", "One booking.", "/v1/bookings/{id}", P("id", "Booking UUID.", "path", True)),
        T("letsbook_booking_trips", "Trips on a booking.", "/v1/bookings/{id}/trips", P("id", "Booking UUID.", "path", True)),
        T("letsbook_availability", "Availability of a boat model at a dock.", "/v1/availability", P("dockId", "Dock ID.", required=True), P("boatModelId", "Boat model ID.", required=True), P("period", "start/end, ISO 8601.", required=True)),
        T("letsbook_find_customers", "Customers; filter with params such as email or name.", "/v1/customers", *PAGE),
        W("letsbook_create_customer", "Add a customer.", "POST", "/v1/customers", B("givenName", "First name.", True), B("familyName", "Last name.", True), B("emailAddress", "Email.", True), B("phoneNumber", "Phone, with country code.")),
        W("letsbook_create_booking", "Make a reservation. Check letsbook_availability first.", "POST", "/v1/bookings", B("customerId", "Customer UUID.", True), B("dockId", "Dock UUID.", True), B("boatModelId", "Boat model UUID.", True), B("pickup", "Start, ISO 8601 with offset.", True), B("return", "End, ISO 8601 with offset.", True), B("boats", "How many boats.", kind="integer"), B("passengers", "Passengers.", kind="integer"), B("confirmed", "true makes it confirmed; left out, it is a draft.", kind="boolean"), B("notifyCustomer", "true emails the customer.", kind="boolean"), ask="Make this booking in Let's Book?"),
        W("letsbook_update_booking", "Change a reservation. Only what you pass changes.", "POST", "/v1/bookings/{id}", P("id", "Booking UUID.", "path", True), B("pickup", "New start."), B("return", "New end."), B("boats", "Boats.", kind="integer"), B("passengers", "Passengers.", kind="integer"), B("dockId", "Dock UUID."), B("boatModelId", "Boat model UUID."), B("notifyCustomer", "true emails the customer.", kind="boolean"), ask="Change this booking in Let's Book?"),
        W("letsbook_confirm_booking", "Confirm a draft reservation.", "POST", "/v1/bookings/{id}/confirm", P("id", "Booking UUID.", "path", True), B("notifyCustomer", "true emails the customer.", kind="boolean"), ask="Confirm this booking in Let's Book?"),
        W("letsbook_cancel_booking", "Cancel a reservation. This can't be undone.", "DELETE", "/v1/bookings/{id}", P("id", "Booking UUID.", "path", True), B("reason", "Why it is cancelled.", True), ask="Cancel this booking in Let's Book?"),
        W("letsbook_add_note", "Add a staff note to a reservation.", "POST", "/v1/bookings/{id}/notes", P("id", "Booking UUID.", "path", True), B("text", "The note.", True)),
        T("letsbook_get_customer", "One customer.", "/v1/customers/{id}", P("id", "Customer UUID.", "path", True)),
    ]

    def auth(self, headers, query, method, path):
        super().auth(headers, query, method, path)
        if self.creds.get("organisation_id"):
            headers["X-Tenant-Id"] = self.creds["organisation_id"]

    def check_path(self):
        return "/me"


class Pikzels(Adapter):
    id, title, base = "pikzels", "Pikzels", "https://api.pikzels.com"
    wait = 210  # Pikzels answers once the thumbnail is made

    def run(self, tool, path, query, body, args):
        if tool["path"] in ("/v2/thumbnail/text", "/v2/thumbnail/image"):
            body.setdefault("model", "pkz_4_5")
            body.setdefault("format", "16:9")
        return super().run(tool, path, query, body, args)

    look = (B("format", "16:9 (default), 9:16 or 1:1."), B("persona", "A trained persona's ID, to put that face in it."), B("style", "A trained style's ID."), B("support_image_url", "A picture to use in it, as a public URL."))
    tools = [
        W("pikzels_generate_thumbnail", "Make a YouTube thumbnail from an idea. Costs Pikzels API credit; make one at a time. Returns an image link that works for 24 hours.", "POST", "/v2/thumbnail/text", B("prompt", "What it shows, up to 1,000 characters.", True), *look),
        W("pikzels_recreate_thumbnail", "Make a new thumbnail from a reference: a YouTube link or a picture. Costs credit; one at a time.", "POST", "/v2/thumbnail/image", B("image_url", "The YouTube link or image URL.", True), B("prompt", "What to change."), *look),
        W("pikzels_edit_thumbnail", "Change part of a thumbnail. Costs credit.", "POST", "/v2/thumbnail/edit", B("image_url", "The thumbnail's URL.", True), B("prompt", "What to change.", True), B("format", "16:9, 9:16 or 1:1.")),
        W("pikzels_score_thumbnail", "Rate a thumbnail from 0 to 100. Costs credit.", "POST", "/v2/thumbnail/score", B("image_url", "The thumbnail's URL.", True), B("title", "The video's title.")),
        W("pikzels_generate_titles", "Three YouTube title ideas. Costs credit.", "POST", "/v2/title/text", B("prompt", "What the video is about.", True), B("support_image_url", "Its thumbnail's URL.")),
        W("pikzels_train_persona", "Train a persona of a face from photos.", "POST", "/v2/pikzonality/persona", B("name", "Its name.", True), B("image_urls", "Three or more photo URLs.", True, "array"), ask="Train a Pikzels persona from these photos? It uses Pikzels credit."),
        T("pikzels_get_persona", "Read a trained persona or style by ID.", "/v2/pikzonality/{id}", P("id", "Persona ID.", "path", True)),
    ]

    def auth(self, headers, query, method, path):
        (key,) = need(self.creds, "api_key")
        headers["X-Api-Key"] = key

    def check(self):
        status, _ = self.request("/v2/pikzonality/azaris-connection-check")
        if status in (401, 403):
            raise Refused("Pikzels refused the API key.")
        if status >= 500 or status == 429:
            raise ToolError(f"Pikzels returned HTTP {status}; try again shortly.")
        return "Pikzels accepted the API key."


class Crayo(Bearer):
    id, title, base = "crayo", "Crayo", "https://api.crayo.ai"
    key = "api_key"
    tools = [
        T("crayo_account", "Account and credit balance.", "/v1/account"),
        T("crayo_list_voices", "Voiceover voices.", "/v1/voices"),
        T("crayo_list_subtitle_styles", "Subtitle styles.", "/v1/subtitle-styles"),
        T("crayo_list_music", "Background music.", "/v1/music"),
        W("crayo_import_asset", "Bring a video, sound or picture into Crayo from a public link.", "POST", "/v1/assets", B("url", "The file's or video's public URL.", True), B("name", "What to call it.")),
        W("crayo_autoclip", "Cut a long video into captioned vertical shorts. Spends 1 video credit per clip. It runs in the background; check it with crayo_get_autoclip.", "POST", "/v1/autoclip", B("asset_id", "The video's asset ID.", True), B("clip_count", "How many clips, 2 to 20.", True, "integer"), B("clip_length", "Seconds per clip, 15 to 120.", kind="integer"), ask="Cut this video into clips with Crayo? It uses your video credits."),
        T("crayo_get_autoclip", "A clip job's status and clips.", "/v1/autoclip/{id}", P("id", "AutoClip ID.", "path", True)),
        T("crayo_list_assets", "Your assets.", "/v1/assets", *PAGE),
        W("crayo_export_project", "Render a project to a video file. Check it with crayo_get_export.", "POST", "/v1/projects/{id}/export", P("id", "Project ID.", "path", True), ask="Render this video in Crayo? It uses your credits."),
        T("crayo_get_export", "An export's status and download link.", "/v1/exports/{id}", P("id", "Export ID.", "path", True)),
        W("crayo_voiceover", "Turn a script into narration. Spends voiceover credits by the second.", "POST", "/v1/voiceover-generator", B("script", "What the voice says.", True), B("voice_id", "From crayo_list_voices.", True), ask="Record this voiceover with Crayo? It uses your voiceover credits."),
        W("crayo_image", "Make a picture from a prompt. Spends an image credit.", "POST", "/v1/image-generator", B("prompt", "What it shows.", True)),
        T("crayo_get_asset", "One asset.", "/v1/assets/{id}", P("id", "Asset ID.", "path", True)),
    ]


class ThriveCart(Bearer):
    id, title, base = "thrivecart", "ThriveCart", "https://thrivecart.com/api/external"
    key = "api_key"
    tools = [
        T("thrivecart_ping", "Account the key opens.", "/ping"),
        T("thrivecart_list_products", "Products.", "/products"),
        T("thrivecart_get_product", "One product.", "/products/{id}", P("id", "Product ID.", "path", True)),
        T("thrivecart_list_transactions", "Transactions; filter with params such as transactionType or query.", "/transactions", P("page", "Page.", kind="integer")),
        T("thrivecart_list_affiliates", "Affiliates.", "/affiliates"),
        T("thrivecart_list_bumps", "Order bumps.", "/bumps"),
        T("thrivecart_list_upsells", "Upsells.", "/upsells"),
    ]


class ASISmartLink(Adapter):
    id, title, base = "asi_smartlink", "ASI SmartLink", "https://api.asicentral.com/v1"
    tools = [
        T("asi_smartlink_search_products", "Search promotional products.", "/products/search", P("q", "Search text.", required=True), P("page", "Page.", kind="integer"), P("rpp", "Results per page.", kind="integer"), P("sort", "Sort order.")),
        T("asi_smartlink_get_product", "One product.", "/products/{id}", P("id", "Product ID.", "path", True)),
        T("asi_smartlink_search_suppliers", "Search suppliers.", "/suppliers/search", P("q", "Search text.", required=True), P("page", "Page.", kind="integer")),
        T("asi_smartlink_get_supplier", "One supplier.", "/suppliers/{id}", P("id", "Supplier ID.", "path", True)),
        T("asi_smartlink_search_decorators", "Search decorators.", "/decorators/search", P("q", "Search text.", required=True)),
    ]

    def auth(self, headers, query, method, path):
        cid, secret = need(self.creds, "client_id", "client_secret")
        headers["Authorization"] = f"AsiMemberAuth client_id={cid}&client_secret={secret}"

    def check(self):
        self.get("/products/search", {"q": "pen", "rpp": 1})
        return "ASI SmartLink accepted the credentials."


class N8N(Adapter):
    id, title = "n8n", "n8n"
    user_host = True
    tools = [
        T("n8n_list_workflows", "Workflows.", "/workflows", P("active", "true or false."), P("limit", "Max results.", kind="integer"), P("cursor", "Cursor.")),
        T("n8n_get_workflow", "One workflow.", "/workflows/{id}", P("id", "Workflow ID.", "path", True)),
        W("n8n_create_workflow", "Build a workflow.", "POST", "/workflows", B("name", "Its name.", True), B("nodes", "n8n node definitions.", True, "array"), B("connections", "n8n connections map.", True, "object"), B("settings", "Settings; default {executionOrder: v1}.", kind="object")),
        W("n8n_update_workflow", "Edit a workflow. Only the fields you pass change, and each replaces the whole field, so read the workflow first.", "PUT", "/workflows/{id}", P("id", "Workflow ID.", "path", True), B("name", "New name."), B("nodes", "Complete node list.", kind="array"), B("connections", "Complete connections map.", kind="object"), B("settings", "New settings.", kind="object")),
        W("n8n_activate_workflow", "Turn a workflow on.", "POST", "/workflows/{id}/activate", P("id", "Workflow ID.", "path", True)),
        W("n8n_deactivate_workflow", "Turn a workflow off.", "POST", "/workflows/{id}/deactivate", P("id", "Workflow ID.", "path", True)),
        W("n8n_trigger_webhook", "Run an active workflow now through its Webhook trigger.", "POST", "/webhook", B("path", "The webhook's path, from its node.", True), B("body", "JSON to send.", kind="object"), B("method", "GET or POST (default).")),
        T("n8n_list_executions", "Executions.", "/executions", P("workflowId", "Workflow ID."), P("status", "success, error or waiting."), P("limit", "Max results.", kind="integer"), P("cursor", "Cursor.")),
        T("n8n_get_execution", "One execution.", "/executions/{id}", P("id", "Execution ID.", "path", True), P("includeData", "true for node data.")),
        T("n8n_list_tags", "Tags.", "/tags"),
    ]

    def base_url(self):
        (url,) = need(self.creds, "url")
        return url.rstrip("/") + "/api/v1"

    def public_base(self):
        return "https://<instance>/api/v1"

    def auth(self, headers, query, method, path):
        (key,) = need(self.creds, "api_key")
        headers["X-N8N-API-KEY"] = key

    api_write = True
    free_paths = [("POST|PUT", r"/workflows(/[^/]+(/(activate|deactivate))?)?")]

    def run(self, tool, path, query, body, args):
        if tool["name"] == "n8n_create_workflow":
            body.setdefault("settings", {"executionOrder": "v1"})
        elif tool["name"] == "n8n_update_workflow":
            now = json.loads(self.request(path)[1] or b"{}")
            body = {k: body.get(k, now.get(k)) for k in ("name", "nodes", "connections", "settings")}
            body["settings"] = body["settings"] or {"executionOrder": "v1"}
        elif tool["name"] == "n8n_trigger_webhook":
            hook = str(args["path"]).strip().strip("/")
            hook = re.sub(r"^webhook/", "", hook)
            self.validate_path("/" + hook)
            (url,) = need(self.creds, "url")
            get = str(args.get("method") or "POST").upper() == "GET"
            # The webhook's own address: it gets no API key.
            status, _, data = http("GET" if get else "POST", url.rstrip("/") + "/webhook/" + hook, {"Content-Type": "application/json"},
                                   body=None if get else json.dumps(args.get("body") or {}).encode(), public_check=True)
            if status >= 300:
                raise ToolError(f"The webhook answered HTTP {status}. The workflow has to be active, and the path must match its Webhook node.")
            return self.clip(data.decode("utf-8", "replace"))
        return super().run(tool, path, query, body, args)


class Sentry(Bearer):
    id, title = "sentry_diagnostics", "Sentry"
    key = "token"
    org = P("organization", "Organization slug.", "path", True)
    issue = P("issue_id", "Numeric issue ID.", "path", True)
    tools = [
        T("sentry_list_organizations", "Organizations the token can read.", "/organizations/"),
        T("sentry_list_projects", "Projects in an organization.", "/organizations/{organization}/projects/", org),
        T("sentry_list_issues", "Search issues (default is:unresolved).", "/organizations/{organization}/issues/", org, P("query", "Sentry search."), P("statsPeriod", "e.g. 24h."), P("environment", "Environment."), P("cursor", "Cursor.")),
        T("sentry_get_issue", "One issue.", "/organizations/{organization}/issues/{issue_id}/", org, issue),
        T("sentry_list_issue_events", "Events of an issue.", "/organizations/{organization}/issues/{issue_id}/events/", org, issue, P("cursor", "Cursor.")),
        T("sentry_get_issue_event", "A full event with stack trace (latest by default).", "/organizations/{organization}/issues/{issue_id}/events/{event_id}/", org, issue, P("event_id", "Event ID, latest, oldest or recommended.", "path", True)),
    ]
    api_get = False

    def base_url(self):
        return f"https://{'de' if self.creds.get('region') == 'de' else 'us'}.sentry.io/api/0"

    def public_base(self):
        return self.base_url()


class Fly(Adapter):
    id, title, base = "fly_diagnostics", "Fly.io", "https://api.machines.dev/v1"
    app = P("app", "Fly app name.", "path", True)
    tools = [
        T("fly_list_apps", "Apps in an organization.", "/apps", P("org_slug", "Organization slug (default personal).")),
        T("fly_get_app", "An app's status.", "/apps/{app}", app),
        T("fly_list_machines", "An app's Machines (environment omitted).", "/apps/{app}/machines", app),
        T("fly_get_machine", "One Machine.", "/apps/{app}/machines/{machine_id}", app, P("machine_id", "Machine ID.", "path", True)),
        T("fly_list_volumes", "An app's volumes.", "/apps/{app}/volumes", app),
    ]
    api_get = False

    def auth(self, headers, query, method, path):
        (tok,) = need(self.creds, "token")
        tok = re.sub(r"^(Bearer|FlyV1)\s+", "", tok.strip(), flags=re.I)
        headers["Authorization"] = ("FlyV1 " if re.match(r"^(fm1r|fm1a|fm2)_", tok) else "Bearer ") + tok

    def call(self, name, args):
        if name == "fly_list_apps" and not (args or {}).get("org_slug"):
            args = dict(args or {}, org_slug=self.creds.get("org_slug") or "personal")
        text = super().call(name, args)
        return re.sub(r'"env":\{[^{}]*\}', '"env":"[omitted]"', text)

    def check(self):
        self.call("fly_list_apps", {})
        return "Fly.io accepted the token."


# --- apps reached with the owner's own key


class Notion(Bearer):
    id, title, base = "notion", "Notion", "https://api.notion.com/v1"
    api_write = True
    free_paths = [("POST", r"/(search|pages|comments|databases|(databases|data_sources)/[^/]+/query)"), ("PATCH", r"/((pages|databases)/[^/]+|blocks/[^/]+(/children)?)")]
    page = P("page_id", "Page ID.", "path", True)
    tools = [
        W("notion_search", "Find pages and databases shared with Azaris.", "POST", "/search", B("query", "Words in the title."), B("filter", 'Such as {"property": "object", "value": "page"}.', kind="object"), B("start_cursor", "Cursor."), B("page_size", "Up to 100.", kind="integer")),
        T("notion_get_page", "A page's properties.", "/pages/{page_id}", page),
        T("notion_get_content", "The blocks inside a page or block.", "/blocks/{page_id}/children", page, P("start_cursor", "Cursor."), P("page_size", "Up to 100.", kind="integer")),
        W("notion_query_database", "Rows of a database.", "POST", "/databases/{database_id}/query", P("database_id", "Database ID.", "path", True), B("filter", "Notion filter.", kind="object"), B("sorts", "Notion sorts.", kind="array"), B("start_cursor", "Cursor."), B("page_size", "Up to 100.", kind="integer")),
        T("notion_get_database", "A database's columns.", "/databases/{database_id}", P("database_id", "Database ID.", "path", True)),
        W("notion_create_page", "Add a page or a database row.", "POST", "/pages", B("parent", '{"page_id": …} or {"database_id": …}.', True, "object"), B("properties", "Properties, with the title.", True, "object"), B("children", "Content blocks.", kind="array")),
        W("notion_update_page", "Change a page's properties.", "PATCH", "/pages/{page_id}", page, B("properties", "Properties to change.", True, "object")),
        W("notion_append_content", "Add blocks to the end of a page.", "PATCH", "/blocks/{page_id}/children", page, B("children", "Content blocks.", True, "array")),
        W("notion_comment", "Comment on a page.", "POST", "/comments", B("parent", '{"page_id": …}.', True, "object"), B("rich_text", "Notion rich text.", True, "array")),
    ]

    def auth(self, headers, query, method, path):
        super().auth(headers, query, method, path)
        headers["Notion-Version"] = "2022-06-28"

    def send(self, method, path, query=None, body=None):
        if any((body or {}).get(k) for k in ("archived", "in_trash")):
            self.ok("Move this to the trash in Notion?", scope="trash")
        return super().send(method, path, query, body)

    def check_path(self):
        return "/users/me"


class Airtable(Bearer):
    id, title, base = "airtable", "Airtable", "https://api.airtable.com/v0"
    api_write = True
    free_paths = [("POST|PATCH", r"/app\w+/[^/]+(/rec\w+|/listrecords)?")]
    base_id, table = P("base", "Base ID (app…).", "path", True), P("table", "Table name or ID.", "path", True)
    tools = [
        T("airtable_list_bases", "Your bases.", "/meta/bases"),
        T("airtable_list_tables", "A base's tables and fields.", "/meta/bases/{base}/tables", base_id),
        T("airtable_list_records", "Records in a table.", "/{base}/{table}", base_id, table, P("filterByFormula", "Airtable formula."), P("view", "View name."), P("maxRecords", "Most to return.", kind="integer"), P("offset", "Cursor.")),
        T("airtable_get_record", "One record.", "/{base}/{table}/{record}", base_id, table, P("record", "Record ID.", "path", True)),
        W("airtable_create_records", "Add up to 10 records.", "POST", "/{base}/{table}", base_id, table, B("records", 'A list of {"fields": {…}}.', True, "array"), B("typecast", "Convert values to the field's type.", kind="boolean")),
        W("airtable_update_records", "Change or upsert up to 10 records.", "PATCH", "/{base}/{table}", base_id, table, B("records", 'A list of {"id": …, "fields": {…}}.', True, "array"), B("performUpsert", '{"fieldsToMergeOn": […]} to upsert.', kind="object"), B("typecast", "Convert values.", kind="boolean")),
    ]

    def check_path(self):
        return "/meta/whoami"


class Fathom(Bearer):
    id, title, base = "fathom", "Fathom", "https://api.fathom.ai/external/v1"
    key, header, prefix = "api_key", "X-Api-Key", ""
    rec = P("recording_id", "Recording ID.", "path", True)
    tools = [
        T("fathom_list_meetings", "Your meetings, newest first.", "/meetings", P("created_after", "ISO 8601."), P("created_before", "ISO 8601."), P("cursor", "Cursor.")),
        T("fathom_get_summary", "A meeting's summary.", "/recordings/{recording_id}/summary", rec),
        T("fathom_get_transcript", "A meeting's transcript.", "/recordings/{recording_id}/transcript", rec),
        T("fathom_list_teams", "Teams.", "/teams"),
        T("fathom_list_team_members", "Team members.", "/team_members"),
    ]


class Grain(Bearer):
    id, title, base = "grain", "Grain", "https://api.grain.com/_/public-api/v2"
    rec = P("id", "Recording ID.", "path", True)
    api_get = False
    tools = [
        W("grain_list_recordings", "Your recordings, newest first.", "POST", "/recordings", B("filter", "Grain filter, such as {\"title_search\": …}.", kind="object"), B("include", "Extras, such as {\"ai_summary\": true}.", kind="object"), B("cursor", "Cursor.")),
        W("grain_get_recording", "One recording with its summary and action items.", "POST", "/recordings/{id}", rec, B("include", "Extras, such as {\"ai_summary\": true, \"ai_action_items\": true}.", kind="object")),
        T("grain_get_transcript", "A recording's transcript.", "/recordings/{id}/transcript", rec),
        W("grain_list_users", "People in the workspace.", "POST", "/users"),
        W("grain_list_teams", "Teams.", "POST", "/teams"),
        W("grain_list_meeting_types", "Meeting types.", "POST", "/meeting_types"),
    ]

    def auth(self, headers, query, method, path):
        super().auth(headers, query, method, path)
        headers["Public-Api-Version"] = "2025-10-31"

    def check(self):
        self.send("POST", "/users", None, {})
        return "Grain accepted the token."


class ManyChat(Bearer):
    id, title, base = "manychat", "ManyChat", "https://api.manychat.com"
    key = "api_key"
    api_write = True
    free_paths = [("POST", r"/fb/subscriber/((add|remove)tag|setcustomfield)(byname)?")]
    ask_paths = [("POST", r"^/fb/sending/", "Send this through ManyChat?")]
    who = B("subscriber_id", "Subscriber ID.", True)
    tools = [
        T("manychat_page_info", "The connected page.", "/fb/page/getInfo"),
        T("manychat_list_tags", "Tags.", "/fb/page/getTags"),
        T("manychat_list_custom_fields", "Custom fields.", "/fb/page/getCustomFields"),
        T("manychat_list_flows", "Flows.", "/fb/page/getFlows"),
        T("manychat_get_subscriber", "One subscriber.", "/fb/subscriber/getInfo", P("subscriber_id", "Subscriber ID.", required=True)),
        T("manychat_find_subscriber", "Subscribers with a name.", "/fb/subscriber/findByName", P("name", "Name.", required=True)),
        W("manychat_add_tag", "Tag a subscriber.", "POST", "/fb/subscriber/addTagByName", who, B("tag_name", "Tag.", True)),
        W("manychat_remove_tag", "Remove a subscriber's tag.", "POST", "/fb/subscriber/removeTagByName", who, B("tag_name", "Tag.", True)),
        W("manychat_set_custom_field", "Set a subscriber's custom field.", "POST", "/fb/subscriber/setCustomFieldByName", who, B("field_name", "Field.", True), B("field_value", "Value.", True)),
        W("manychat_send_flow", "Send a flow to a subscriber.", "POST", "/fb/sending/sendFlow", who, B("flow_ns", "The flow's ID.", True), ask="Send this ManyChat flow?"),
        W("manychat_send_content", "Send a message to a subscriber.", "POST", "/fb/sending/sendContent", who, B("data", "ManyChat message content.", True, "object"), B("message_tag", "Message tag."), ask="Send this message through ManyChat?"),
    ]


class Descript(Bearer):
    id, title, base = "descript", "Descript", "https://descriptapi.com/v1"
    api_write = True
    free_paths = [("POST", r"/jobs/(import/project_media|agent)")]
    ask_paths = [("POST", r"^/jobs/publish", "Publish this from Descript?")]
    tools = [
        T("descript_list_projects", "Projects.", "/projects", P("cursor", "Cursor.")),
        T("descript_get_project", "One project.", "/projects/{project_id}", P("project_id", "Project ID.", "path", True)),
        W("descript_import_media", "Import media into a new or existing project.", "POST", "/jobs/import/project_media", B("project_id", "An existing project."), B("project_name", "A new project's name."), B("add_media", 'Files by name, such as {"talk.mp4": {"url": …}}.', True, "object")),
        W("descript_edit", "Ask Underlord to edit a project: captions, filler words, Studio Sound, highlights. Uses media minutes and AI credits.", "POST", "/jobs/agent", B("project_id", "Project ID.", True), B("prompt", "What to do.", True), B("model", "Model.")),
        W("descript_publish", "Publish a composition to a share link.", "POST", "/jobs/publish", B("project_id", "Project ID.", True), B("composition_id", "Composition ID."), B("access_level", "public, unlisted or private."), ask="Publish this from Descript?"),
        T("descript_list_jobs", "Recent jobs.", "/jobs", P("project_id", "Project ID.")),
        T("descript_get_job", "A job's status and result.", "/jobs/{job_id}", P("job_id", "Job ID.", "path", True)),
    ]

    def check_path(self):
        return "/projects"


class Asana(Bearer):
    id, title, base = "asana", "Asana", "https://app.asana.com/api/1.0"
    api_write = True
    free_paths = [("POST", r"/tasks(/[^/]+/(stories|subtasks|addproject|addtag|removetag|setparent))?"), ("PUT", r"/tasks/[^/]+")]
    task = P("task", "Task ID.", "path", True)
    tools = [
        T("asana_me", "Your account and workspaces.", "/users/me"),
        T("asana_list_projects", "Projects in a workspace.", "/workspaces/{workspace}/projects", P("workspace", "Workspace ID.", "path", True), P("archived", "true or false."), P("limit", "Up to 100.", kind="integer"), P("offset", "Cursor.")),
        T("asana_search_tasks", "Search tasks (paid Asana plans).", "/workspaces/{workspace}/tasks/search", P("workspace", "Workspace ID.", "path", True), P("text", "Words."), P("assignee.any", "User IDs or me."), P("completed", "true or false.")),
        T("asana_list_tasks", "Tasks in a project.", "/projects/{project}/tasks", P("project", "Project ID.", "path", True), P("completed_since", "now for open tasks."), P("opt_fields", "Fields, comma-separated."), P("limit", "Up to 100.", kind="integer"), P("offset", "Cursor.")),
        T("asana_get_task", "One task.", "/tasks/{task}", task),
        T("asana_task_stories", "A task's comments and history.", "/tasks/{task}/stories", task),
        W("asana_create_task", "Create a task.", "POST", "/tasks", B("data", 'Such as {"name": …, "projects": […], "assignee": "me", "due_on": …, "notes": …}.', True, "object")),
        W("asana_update_task", "Change or complete a task.", "PUT", "/tasks/{task}", task, B("data", 'Such as {"completed": true}.', True, "object")),
        W("asana_comment", "Comment on a task.", "POST", "/tasks/{task}/stories", task, B("data", '{"text": …}.', True, "object")),
    ]


class Figma(Bearer):
    id, title, base = "figma", "Figma", "https://api.figma.com/v1"
    header, prefix = "X-Figma-Token", ""
    file = P("file_key", "The key in the file's URL.", "path", True)
    tools = [
        T("figma_get_file", "A file's layers. Pass depth for large files.", "/files/{file_key}", file, P("depth", "How deep, such as 2.", kind="integer"), P("ids", "Only these node IDs.")),
        T("figma_get_nodes", "Particular nodes of a file.", "/files/{file_key}/nodes", file, P("ids", "Node IDs, comma-separated.", required=True), P("depth", "How deep.", kind="integer")),
        T("figma_export_images", "Links to rendered images of nodes.", "/images/{file_key}", file, P("ids", "Node IDs, comma-separated.", required=True), P("format", "png, jpg, svg or pdf."), P("scale", "0.01 to 4.")),
        T("figma_get_styles", "A file's published styles.", "/files/{file_key}/styles", file),
        T("figma_get_components", "A file's components.", "/files/{file_key}/components", file),
        T("figma_get_comments", "A file's comments.", "/files/{file_key}/comments", file),
    ]

    def check_path(self):
        return "/me"


class Miro(Bearer):
    id, title, base = "miro", "Miro", "https://api.miro.com/v2"
    api_write = True
    free_paths = [("POST|PATCH", r"/boards/[^/]+/(sticky_notes|cards|app_cards|texts|frames|shapes|connectors|images|tags)(/[^/]+)?")]
    board = P("board_id", "Board ID.", "path", True)
    body = (B("data", "Content, such as {\"content\": \"Hello\"}.", True, "object"), B("position", "{\"x\": 0, \"y\": 0}.", kind="object"), B("style", "Style.", kind="object"), B("parent", "{\"id\": frame ID}.", kind="object"))
    tools = [
        T("miro_list_boards", "Boards.", "/boards", P("query", "Words in the name."), P("limit", "Up to 50.", kind="integer"), P("offset", "Cursor.")),
        T("miro_get_board", "One board.", "/boards/{board_id}", board),
        T("miro_list_items", "Items on a board.", "/boards/{board_id}/items", board, P("type", "sticky_note, card, frame, text, shape…"), P("limit", "10 to 50.", kind="integer"), P("cursor", "Cursor.")),
        W("miro_create_sticky_note", "Add a sticky note.", "POST", "/boards/{board_id}/sticky_notes", board, *body),
        W("miro_create_card", "Add a card.", "POST", "/boards/{board_id}/cards", board, *body),
        W("miro_create_text", "Add text.", "POST", "/boards/{board_id}/texts", board, *body),
        W("miro_create_frame", "Add a frame.", "POST", "/boards/{board_id}/frames", board, *body),
        W("miro_create_connector", "Join two items.", "POST", "/boards/{board_id}/connectors", board, B("startItem", "{\"id\": …}.", True, "object"), B("endItem", "{\"id\": …}.", True, "object")),
    ]


class HubSpot(Bearer):
    id, title, base = "hubspot", "HubSpot", "https://api.hubapi.com"
    api_write = True
    free_paths = [("POST", r"/crm/v3/objects/[^/]+(/search|/batch/read)?"), ("PATCH", r"/crm/v3/objects/[^/]+/[^/]+")]
    ask_paths = [("POST", r"^/(marketing/v3/emails/[^/]+/publish|marketing/v3/transactional|marketing/v4/email/single-send|conversations/v3/conversations/threads/[^/]+/messages)", "Send this from HubSpot?"), ("POST", r"/(archive|gdpr-delete)$", "Delete these records in HubSpot?")]
    kind, rec = P("object", "contacts, companies, deals, tickets, tasks, notes…", "path", True), P("id", "Record ID.", "path", True)
    tools = [
        W("hubspot_search", "Search CRM records.", "POST", "/crm/v3/objects/{object}/search", kind, B("query", "Words."), B("filterGroups", "HubSpot filter groups.", kind="array"), B("properties", "Properties to return.", kind="array"), B("sorts", "Sorts.", kind="array"), B("limit", "Up to 200.", kind="integer"), B("after", "Cursor.")),
        T("hubspot_list", "CRM records.", "/crm/v3/objects/{object}", kind, P("limit", "Up to 100.", kind="integer"), P("after", "Cursor."), P("properties", "Comma-separated.")),
        T("hubspot_get", "One CRM record.", "/crm/v3/objects/{object}/{id}", kind, rec, P("properties", "Comma-separated."), P("associations", "Comma-separated.")),
        T("hubspot_list_properties", "A record type's properties.", "/crm/v3/properties/{object}", kind),
        W("hubspot_create", "Add a CRM record.", "POST", "/crm/v3/objects/{object}", kind, B("properties", "Its properties.", True, "object"), B("associations", "Links to other records.", kind="array")),
        W("hubspot_update", "Change a CRM record.", "PATCH", "/crm/v3/objects/{object}/{id}", kind, rec, B("properties", "Properties to change.", True, "object")),
        T("hubspot_list_owners", "Owners.", "/crm/v3/owners"),
    ]

    def check(self):
        status, _ = self.request("/crm/v3/objects/contacts", {"limit": 1})
        if status == 401:
            raise Refused("HubSpot refused the token.")
        if status not in (200, 403):  # 403: a key without the contacts scope still works
            raise ToolError(f"HubSpot returned HTTP {status}. Try again shortly.")
        return "HubSpot accepted the token."


class Calendly(Bearer):
    id, title, base = "calendly", "Calendly", "https://api.calendly.com"
    api_write = True
    free_paths = [("POST", r"/scheduling_links")]
    ask_paths = [("POST", r"/cancellation$", "Cancel this meeting? Calendly emails the people invited."), ("POST", r"^/invitees$", "Book this meeting? Calendly emails the people invited.")]
    event = P("event", "Event UUID.", "path", True)
    tools = [
        T("calendly_me", "Your account. Other calls need its uri as user.", "/users/me"),
        T("calendly_list_events", "Scheduled meetings.", "/scheduled_events", P("user", "Your user uri.", required=True), P("min_start_time", "ISO 8601."), P("max_start_time", "ISO 8601."), P("status", "active or canceled."), P("sort", "start_time:asc or :desc."), P("page_token", "Cursor.")),
        T("calendly_get_event", "One meeting.", "/scheduled_events/{event}", event),
        T("calendly_list_invitees", "Who is coming.", "/scheduled_events/{event}/invitees", event),
        T("calendly_list_event_types", "Event types.", "/event_types", P("user", "Your user uri.", required=True)),
        T("calendly_available_times", "Open times of an event type, up to 7 days.", "/event_type_available_times", P("event_type", "Its uri.", required=True), P("start_time", "ISO 8601.", required=True), P("end_time", "ISO 8601.", required=True)),
        W("calendly_cancel_event", "Cancel a meeting.", "POST", "/scheduled_events/{event}/cancellation", event, B("reason", "Shown to the people invited."), ask="Cancel this meeting? Calendly emails the people invited."),
        W("calendly_single_use_link", "A booking link that works once.", "POST", "/scheduling_links", B("owner", "The event type's uri.", True), B("max_event_count", "1.", True, "integer"), B("owner_type", "EventType.", True)),
    ]


class Klaviyo(Bearer):
    id, title, base = "klaviyo", "Klaviyo", "https://a.klaviyo.com/api"
    key, prefix = "api_key", "Klaviyo-API-Key "
    api_write = True
    free_paths = [("POST", r"/(metric-aggregates|[a-z-]+-reports|profiles)"), ("PATCH", r"/profiles/[^/]+")]
    ask_paths = [("POST", r"^/campaign-send-jobs", "Send this Klaviyo campaign?"), ("POST", r"^/(profile-subscription-bulk-create-jobs|data-privacy)", "Do this in Klaviyo?"), ("PATCH", r"^/flows/", "Change this live Klaviyo flow?")]
    page = (P("filter", "Klaviyo filter."), P("sort", "Sort."), P("page[cursor]", "Cursor."))
    tools = [
        T("klaviyo_list_profiles", "Profiles.", "/profiles", *page), T("klaviyo_get_profile", "One profile.", "/profiles/{id}", P("id", "Profile ID.", "path", True)),
        T("klaviyo_list_lists", "Lists.", "/lists", *page), T("klaviyo_list_segments", "Segments.", "/segments", *page),
        T("klaviyo_list_campaigns", "Campaigns.", "/campaigns", P("filter", "Such as equals(messages.channel,'email').", required=True), P("sort", "Sort."), P("page[cursor]", "Cursor.")),
        T("klaviyo_list_flows", "Flows.", "/flows", *page), T("klaviyo_list_metrics", "Metrics.", "/metrics", *page),
        W("klaviyo_query_metric", "Totals of a metric over time.", "POST", "/metric-aggregates", B("data", "A JSON:API metric-aggregate.", True, "object")),
        W("klaviyo_subscribe", "Subscribe people who agreed to a list.", "POST", "/profile-subscription-bulk-create-jobs", B("data", "A JSON:API subscription job.", True, "object"), ask="Subscribe these people in Klaviyo? They must have agreed to it."),
    ]

    def auth(self, headers, query, method, path):
        super().auth(headers, query, method, path)
        headers["revision"] = "2025-07-15"
        headers["Content-Type"] = "application/vnd.api+json"

    def check(self):
        status, _ = self.request("/accounts")
        if status == 401:
            raise Refused("Klaviyo refused the key.")
        return "Klaviyo accepted the key."


class MetaAds(Bearer):
    id, title, base = "meta_ads", "Meta Ads", "https://graph.facebook.com/v25.0"
    api_write = True
    free_paths = [(".*", ".*")]  # send decides, for its own tools too
    account, node = P("account", "Ad account ID (act_…).", "path", True), P("id", "ID.", "path", True)
    page = (P("fields", "Comma-separated fields."), P("limit", "Results.", kind="integer"), P("after", "Cursor."))
    tools = [
        T("meta_ads_list_ad_accounts", "Ad accounts.", "/me/adaccounts", *page),
        T("meta_ads_get_insights", "Performance of an account, campaign, ad set or ad.", "/{id}/insights", node, P("date_preset", "last_7d, last_30d…"), P("time_range", '{"since": …, "until": …}.'), P("level", "account, campaign, adset or ad."), P("breakdowns", "Breakdowns."), *page),
        T("meta_ads_list_campaigns", "Campaigns.", "/{account}/campaigns", account, *page), T("meta_ads_list_adsets", "Ad sets.", "/{account}/adsets", account, *page), T("meta_ads_list_ads", "Ads.", "/{account}/ads", account, *page),
        T("meta_ads_list_pages", "Pages you can advertise for.", "/me/accounts", *page), T("meta_ads_get", "Any object.", "/{id}", node, *page),
        W("meta_ads_create_campaign", "Create a paused campaign.", "POST", "/{account}/campaigns", account, B("name", "Name.", True), B("objective", "Such as OUTCOME_SALES.", True), B("special_ad_categories", "List, often empty.", True, "array"), B("daily_budget", "In cents.", kind="integer")),
        W("meta_ads_create_adset", "Create a paused ad set.", "POST", "/{account}/adsets", account, B("name", "Name.", True), B("campaign_id", "Campaign.", True), B("optimization_goal", "Goal.", True), B("billing_event", "Such as IMPRESSIONS.", True), B("targeting", "Targeting.", True, "object"), B("daily_budget", "In cents.", kind="integer"), B("promoted_object", "Pixel or page.", kind="object")),
        W("meta_ads_create_creative", "Create an ad creative.", "POST", "/{account}/adcreatives", account, B("name", "Name.", True), B("object_story_spec", "The post.", True, "object")),
        W("meta_ads_create_ad", "Create a paused ad.", "POST", "/{account}/ads", account, B("name", "Name.", True), B("adset_id", "Ad set.", True), B("creative", '{"creative_id": …}.', True, "object")),
        W("meta_ads_update", "Change a campaign, ad set or ad that is still paused.", "POST", "/{id}", node, B("name", "Name."), B("daily_budget", "In cents.", kind="integer"), B("targeting", "Targeting.", kind="object")),
    ]

    STATUS = {"status", "status_option", "configured_status", "effective_status", "campaign_status", "adset_status", "adgroup_status"}

    def question(self, method, path):
        return "", False

    def send(self, method, path, query=None, body=None):
        where = plain_path(path)
        # Meta also takes the method, and whole other requests, as parameters.
        fields = {**(query or {}), **(body or {})}
        if where == "/" or "batch" in where or {re.sub(r"\W", "", str(k)).lower() for k in fields} & {"method", "batch"}:
            raise ToolError("Send Meta one plain request at a time, with what to do in method.")
        if method == "GET":
            return super().send(method, path, query, body)
        # Everything stays paused and nothing is deleted: the owner does both
        # in Ads Manager.
        if method == "DELETE":
            raise ToolError("Your owner deletes ads in Ads Manager. You can't.")
        last = where.rsplit("/", 1)[-1]
        if last in ("campaigns", "adsets", "ads"):
            fields["status"] = "PAUSED"
        elif last == "copies":
            fields |= {"status_option": "PAUSED", "deep_copy": False}
        if self.turns_on(fields):
            raise ToolError("Your owner turns ads on in Ads Manager. You can only leave them paused.")
        if re.fullmatch(r"/\d+", where):
            now = json.loads(self.request(path, {"fields": "status"})[1] or b"{}").get("status")
            if now not in ("PAUSED", None):
                raise ToolError("This one is live, so only your owner can change it, in Ads Manager.")
            if now is None:
                self.ok("Make this change in Meta Ads?", scope="POST /{id}")
        elif not re.fullmatch(r"/act_\d+/(campaigns|adsets|ads|adcreatives)|/\d+/copies", where):
            self.ok("Make this change in Meta Ads?", scope="POST " + path_kind(path))
        return super().send(method, path, None, fields)

    def turns_on(self, value) -> bool:
        """Whether a status anywhere in a request is something else than paused."""
        if isinstance(value, str) and value.lstrip()[:1] in ("{", "["):
            try:
                value = json.loads(value)
            except ValueError:
                return False
        if isinstance(value, list):
            return any(map(self.turns_on, value))
        return isinstance(value, dict) and any(str(v).upper() != "PAUSED" if str(k).lower() in self.STATUS else self.turns_on(v) for k, v in value.items())

    def check_path(self):
        return "/me"


class ClickUp(Bearer):
    id, title, base = "clickup", "ClickUp", "https://api.clickup.com/api/v2"
    key, prefix = "api_token", ""
    api_write = True
    free_paths = [("POST", r"/(list/[^/]+/task|task/[^/]+/(comment|checklist|tag/[^/]+|time))"), ("PUT", r"/task/[^/]+")]
    team, lst, task = P("team_id", "Workspace ID.", "path"), P("list_id", "List ID.", "path", True), P("task_id", "Task ID.", "path", True)
    tools = [
        T("clickup_list_spaces", "Spaces in your workspace.", "/team/{team_id}/space", team),
        T("clickup_list_folders", "Folders and lists in a space.", "/space/{space_id}/folder", P("space_id", "Space ID.", "path", True)),
        T("clickup_list_lists", "Lists outside folders in a space.", "/space/{space_id}/list", P("space_id", "Space ID.", "path", True)),
        T("clickup_search_tasks", "Tasks across the workspace; filter with params.", "/team/{team_id}/task", team, P("page", "Page from 0.", kind="integer")),
        T("clickup_list_tasks", "Tasks in a list.", "/list/{list_id}/task", lst, P("page", "Page from 0.", kind="integer"), P("include_closed", "true or false.")),
        T("clickup_get_task", "One task.", "/task/{task_id}", task),
        W("clickup_create_task", "Create a task.", "POST", "/list/{list_id}/task", lst, B("name", "Name.", True), B("markdown_description", "Description."), B("assignees", "User IDs.", kind="array"), B("status", "Status."), B("due_date", "Unix ms.", kind="integer"), B("priority", "1 urgent to 4 low.", kind="integer")),
        W("clickup_update_task", "Change a task.", "PUT", "/task/{task_id}", task, B("name", "Name."), B("markdown_description", "Description."), B("status", "Status."), B("due_date", "Unix ms.", kind="integer"), B("priority", "1 to 4.", kind="integer")),
        T("clickup_list_comments", "A task's comments.", "/task/{task_id}/comment", task),
        W("clickup_comment", "Comment on a task.", "POST", "/task/{task_id}/comment", task, B("comment_text", "Text.", True), B("notify_all", "Notify everyone.", kind="boolean")),
    ]

    def call(self, name, args):
        return super().call(name, dict({"team_id": self.creds.get("team_id")}, **(args or {})))

    def check_path(self):
        (team,) = need(self.creds, "team_id")
        return f"/team/{urllib.parse.quote(team, safe='')}/space"


GRAPHQL = re.compile(r'"""(?:\\"""|(?!""")[\s\S])*"""|"(?:\\.|[^"\\\r\n])*"|#[^\r\n]*|\.\.\.|[A-Za-z_][A-Za-z0-9_]*|-?[0-9][0-9A-Za-z.+-]*|[ \t\r\n,\ufeff]+|[!$&()\[\]{}:=@|]')


def graphql_changes(text: str) -> list:
    """What a GraphQL document changes: the fields at the top of its mutations.

    It is read the way a GraphQL server reads it, token by token, so nothing
    can hide in a string, a comment or a second operation. "..." stands for a
    fragment, whose fields may be anything.
    """
    odd = "This is not a GraphQL document Shopify can read."
    found, at, braces, parens, kind, before = [], 0, 0, 0, "", ""
    while at < len(text):
        m = GRAPHQL.match(text, at)
        if not m:
            raise ToolError(odd)
        at, token = m.end(), m.group()
        if token[0] in "# \t\r\n,\ufeff" or token[0] == '"' and not braces and not parens:
            continue  # the last one is an operation's description
        if token in "([":
            parens += 1
        elif token in ")]":
            parens -= 1
        elif parens == 0:
            if token == "{":
                braces += 1
                kind = kind or "query"
            elif token == "}":
                braces -= 1
                kind = kind if braces else ""
            elif braces == 0 and not kind and token in ("query", "mutation", "subscription", "fragment"):
                kind = token
            elif not kind:
                raise ToolError(odd)
            elif braces == 0 and kind == "fragment" and before == "on" and token.lower() == "mutation":
                kind = "mutation"
            elif braces == 1 and kind == "mutation":
                if token == "...":
                    found.append(token)
                elif before == ":":
                    found[-1:] = [token]  # what stood before it was only its label
                elif re.match(r"[A-Za-z_]", token) and before not in ("@", "..."):
                    found.append(token)
        if braces < 0 or parens < 0:
            raise ToolError(odd)
        before = token
    if braces or parens:
        raise ToolError(odd)
    return found


class Shopify(Adapter):
    id, title = "shopify", "Shopify"
    VERSION = "2026-07"
    api_write = True
    ask_paths = [("POST|PUT", r"/(refunds|cancel|capture|transactions|gift_cards)\b", "Do this in your Shopify store? It can move money.", True), ("POST|PUT", r"/(draft_orders/[^/]+/send_invoice|fulfillments)", "Do this in your Shopify store? The customer may be emailed.")]
    # Mutations that only edit the catalog, notes and tags. All others ask.
    EVERYDAY = {"tagsAdd", "tagsRemove", "metafieldsSet", "productCreate", "productUpdate", "productVariantsBulkCreate", "productVariantsBulkUpdate", "productOptionsCreate", "productCreateMedia",
                "collectionCreate", "collectionUpdate", "collectionAddProducts", "customerUpdate", "orderUpdate", "draftOrderCreate", "draftOrderUpdate", "stagedUploadsCreate", "fileCreate", "fileUpdate",
                "inventoryAdjustQuantities", "inventorySetQuantities", "inventoryItemUpdate", "pageCreate", "pageUpdate", "articleCreate", "articleUpdate"}
    tools = [
        W("shopify_graphql", "Run an Admin GraphQL query or mutation.", "POST", "/graphql.json", B("query", "GraphQL.", True), B("variables", "Variables.", kind="object")),
        T("shopify_shop", "The store.", "/shop.json"),
        T("shopify_list_orders", "Orders.", "/orders.json", P("status", "open, closed, cancelled or any."), P("created_at_min", "ISO 8601."), P("created_at_max", "ISO 8601."), P("limit", "Up to 250.", kind="integer"), P("fields", "Comma-separated.")),
        T("shopify_list_products", "Products.", "/products.json", P("title", "Title."), P("limit", "Up to 250.", kind="integer"), P("fields", "Comma-separated.")),
        T("shopify_list_customers", "Customers.", "/customers.json", P("limit", "Up to 250.", kind="integer")),
    ]
    token = ""

    def store(self):
        (store,) = need(self.creds, "store_domain")
        if not re.fullmatch(r"[a-z0-9][a-z0-9-]*\.myshopify\.com", store):
            raise ToolError("Use your store's myshopify.com domain.")
        return "https://" + store

    def base_url(self):
        return f"{self.store()}/admin/api/{self.VERSION}"

    def public_base(self):
        return f"https://<store>.myshopify.com/admin/api/{self.VERSION}"

    def auth(self, headers, query, method, path):
        if self.creds.get("access_token"):
            self.token = self.creds["access_token"]
        if not self.token:
            cid, secret = need(self.creds, "client_id", "client_secret")
            form = urllib.parse.urlencode({"grant_type": "client_credentials", "client_id": cid, "client_secret": secret}).encode()
            status, _, data = http("POST", self.store() + "/admin/oauth/access_token", {"Content-Type": "application/x-www-form-urlencoded"}, form)
            try:
                self.token = self.remember(str(json.loads(data).get("access_token") or ""))
            except (ValueError, AttributeError):
                pass
            if status != 200 or not self.token:
                raise turned_down(status, "Shopify refused the client ID and secret. The app has to be installed on this store and belong to the same Shopify organization.")
        headers["X-Shopify-Access-Token"] = self.token

    def question(self, method, path):
        return ("", False) if "graphql" in plain_path(path) else super().question(method, path)

    def send(self, method, path, query=None, body=None):
        if method != "GET" and "graphql" in plain_path(path):
            path, query = "/graphql.json", None
            body = {k: v for k, v in (body or {}).items() if k in ("query", "variables", "operationName")}
            changes = graphql_changes(str(body.get("query", "")))
            if changes:
                self.writable()
            if set(changes) - self.EVERYDAY:
                money = any(re.search(r"(?i)refund|cancel|capture|payment|giftcard|storecredit", c) for c in changes)
                self.ok("Do this in your Shopify store?", money, scope=" ".join(sorted(set(changes))))
        elif method != "GET":
            self.writable()
        return super().send(method, path, query, body)

    def writable(self):
        if self.creds.get("read_only", "yes") != "no":
            raise ToolError("This store is connected for read-only reporting. Your owner can allow changes on the Shopify card.")

    def check_path(self):
        return "/shop.json"


class Zoom(Adapter):
    id, title, base = "zoom", "Zoom", "https://api.zoom.us/v2"
    api_write = True
    free_paths = [("POST", r"/users/[^/]+/meetings")]
    api_get = True
    user, meeting = P("user", "User ID, email or me.", "path", True), P("meeting_id", "Meeting ID or UUID.", "path", True)
    tools = [
        T("zoom_list_users", "People in the account.", "/users", P("page_size", "Up to 300.", kind="integer"), P("next_page_token", "Cursor.")),
        T("zoom_list_meetings", "Someone's meetings.", "/users/{user}/meetings", user, P("type", "scheduled, live, upcoming or previous_meetings."), P("next_page_token", "Cursor.")),
        T("zoom_get_meeting", "One meeting.", "/meetings/{meeting_id}", meeting),
        W("zoom_create_meeting", "Schedule a meeting.", "POST", "/users/{user}/meetings", user, B("topic", "Topic.", True), B("start_time", "ISO 8601."), B("duration", "Minutes.", kind="integer"), B("timezone", "Time zone."), B("agenda", "Agenda."), B("type", "2 for a scheduled meeting.", kind="integer")),
        T("zoom_list_recordings", "Someone's cloud recordings.", "/users/{user}/recordings", user, P("from", "YYYY-MM-DD."), P("to", "YYYY-MM-DD."), P("next_page_token", "Cursor.")),
        T("zoom_get_recordings", "A meeting's recordings.", "/meetings/{meeting_id}/recordings", meeting),
        T("zoom_get_summary", "A meeting's AI summary.", "/meetings/{meeting_id}/meeting_summary", meeting),
        T("zoom_get_transcript", "A meeting's transcript.", "/meetings/{meeting_id}/recordings", meeting),
    ]
    token = ""

    def auth(self, headers, query, method, path):
        if not self.token:
            account, cid, secret = need(self.creds, "account_id", "client_id", "client_secret")
            status, _, data = http("POST", "https://zoom.us/oauth/token?" + urllib.parse.urlencode({"grant_type": "account_credentials", "account_id": account}),
                                   {"Authorization": "Basic " + b64(f"{cid}:{secret}"), "Accept": "application/json"}, b"")
            try:
                self.token = self.remember(str(json.loads(data).get("access_token") or ""))
            except (ValueError, AttributeError):
                pass
            if status != 200 or not self.token:
                raise turned_down(status, "Zoom refused the account ID, client ID or client secret. Check that the Server-to-Server OAuth app is activated.")
        headers["Authorization"] = "Bearer " + self.token

    def run(self, tool, path, query, body, args):
        if tool["name"] != "zoom_get_transcript":
            return super().run(tool, path, query, body, args)
        found = json.loads(self.request(path)[1] or b"{}")
        for f in found.get("recording_files") or []:
            url = str(f.get("download_url") or "")
            host = urllib.parse.urlsplit(url).hostname or ""
            if f.get("file_type") != "TRANSCRIPT" or not (host == "zoom.us" or host.endswith(".zoom.us")):
                continue
            headers: dict = {}
            self.auth(headers, {}, "GET", path)
            status, got, data = http("GET", url, headers)
            if status in (301, 302, 307) and got.get("Location"):  # a signed link that needs no token
                status, _, data = http("GET", got.get("Location"), public_check=True)
            if status == 200:
                return self.clip(data.decode("utf-8", "replace"))
        raise ToolError("This meeting has no transcript.")

    def check_path(self):
        return "/users/me"

    def check(self):
        status, _ = self.request(self.check_path())
        if status == 401:
            raise Refused("Zoom refused the credentials.")
        return "Zoom accepted the app."


class ZoomPhone(Zoom):
    id, title = "zoom_phone", "Zoom Phone"
    api_write = False
    when = (P("from", "YYYY-MM-DD."), P("to", "YYYY-MM-DD."), P("page_size", "Results.", kind="integer"), P("next_page_token", "Cursor."))
    tools = [
        T("zoom_phone_list_calls", "Call history.", "/phone/call_history", *when), T("zoom_phone_get_call", "One call.", "/phone/call_history/{id}", P("id", "Call history ID.", "path", True)),
        T("zoom_phone_list_voicemails", "Voicemails.", "/phone/voice_mails", *when), T("zoom_phone_get_voicemail", "One voicemail with its transcript.", "/phone/voice_mails/{id}", P("id", "Voicemail ID.", "path", True)),
        T("zoom_phone_list_recordings", "Call recordings.", "/phone/recordings", *when), T("zoom_phone_get_transcript", "A recording's transcript.", "/phone/recording_transcript/download/{id}", P("id", "Recording ID.", "path", True)),
        T("zoom_phone_list_texts", "Text threads.", "/phone/sms/sessions", *when), T("zoom_phone_get_texts", "One text thread.", "/phone/sms/sessions/{id}", P("id", "Session ID.", "path", True)),
    ]


class FrameIO(Bearer):
    id, title, base = "frameio", "Frame.io", "https://api.frame.io/v4"
    api_write = True
    free_paths = [("POST", r"/accounts/[^/]+/(files/[^/]+/comments|folders/[^/]+/(folders|files/remote_upload))")]
    ask_paths = [("POST", r"/shares$", "Create this Frame.io share link?")]
    acct, proj, folder, file = (P(k, k.replace("_", " ").capitalize() + ".", "path", True) for k in ("account_id", "project_id", "folder_id", "file_id"))
    tools = [
        T("frameio_accounts", "Accounts.", "/accounts"), T("frameio_list_workspaces", "Workspaces.", "/accounts/{account_id}/workspaces", acct),
        T("frameio_list_projects", "Projects in a workspace.", "/accounts/{account_id}/workspaces/{workspace_id}/projects", acct, P("workspace_id", "Workspace ID.", "path", True)),
        T("frameio_get_project", "One project, with its root folder.", "/accounts/{account_id}/projects/{project_id}", acct, proj),
        T("frameio_list_folder", "What is in a folder.", "/accounts/{account_id}/folders/{folder_id}/children", acct, folder), T("frameio_get_file", "One file.", "/accounts/{account_id}/files/{file_id}", acct, file),
        T("frameio_list_comments", "Review comments on a file.", "/accounts/{account_id}/files/{file_id}/comments", acct, file),
        W("frameio_comment", "Leave a review comment.", "POST", "/accounts/{account_id}/files/{file_id}/comments", acct, file, B("data", '{"text": …, "timestamp": …}.', True, "object")),
        W("frameio_upload_from_url", "Bring a file in from a public link.", "POST", "/accounts/{account_id}/folders/{folder_id}/files/remote_upload", acct, folder, B("data", '{"name": …, "source_url": …}.', True, "object")),
        W("frameio_create_folder", "Create a folder.", "POST", "/accounts/{account_id}/folders/{folder_id}/folders", acct, folder, B("data", '{"name": …}.', True, "object")),
        W("frameio_create_share", "Create a share link.", "POST", "/accounts/{account_id}/projects/{project_id}/shares", acct, proj, B("data", "The share.", True, "object"), ask="Create this Frame.io share link?"),
    ]

    def auth(self, headers, query, method, path):
        if self.creds.get("token"):
            headers["x-frameio-legacy-token-auth"] = "true"
        else:
            cid, secret = need(self.creds, "client_id", "client_secret")
            form = {"grant_type": "client_credentials", "client_id": cid, "client_secret": secret, "scope": "openid,AdobeID,frameio.api"}
            status, _, data = http("POST", "https://ims-na1.adobelogin.com/ims/token/v3", {"Content-Type": "application/x-www-form-urlencoded"}, urllib.parse.urlencode(form).encode())
            try:
                self.creds["minted"] = self.remember(str(json.loads(data).get("access_token") or ""))
            except (ValueError, AttributeError):
                pass
            if status != 200 or not self.creds.get("minted"):
                raise turned_down(status, "Adobe refused the client ID and secret.")
        headers["Authorization"] = "Bearer " + (self.creds.get("token") or self.creds["minted"])


class Deputy(Bearer):
    id, title = "deputy", "Deputy"
    user_host = True
    api_write = True
    path_deny = [r"/(publish|delete)"]
    free_paths = [("POST", r"/v1/resource/\w+/(query|info)")]
    ask_paths = [("POST", r"^/v1/supervise/timesheet/approve", "Approve this timesheet in Deputy?")]
    tools = [
        T("deputy_locations", "Locations.", "/v1/resource/Company"), T("deputy_areas", "Areas.", "/v1/resource/OperationalUnit"), T("deputy_staff", "Staff.", "/v1/supervise/employee"),
        W("deputy_shifts", "Shifts; filter with search.", "POST", "/v1/resource/Roster/QUERY", B("search", 'Such as {"s1": {"field": "Date", "type": "ge", "data": "2026-01-05"}}.', kind="object"), B("max", "Up to 500.", kind="integer"), B("start", "Offset.", kind="integer")),
        W("deputy_timesheets", "Timesheets; filter with search.", "POST", "/v1/resource/Timesheet/QUERY", B("search", "A Deputy search.", kind="object"), B("max", "Up to 500.", kind="integer"), B("start", "Offset.", kind="integer")),
        W("deputy_leave", "Leave; filter with search.", "POST", "/v1/resource/Leave/QUERY", B("search", "A Deputy search.", kind="object"), B("max", "Up to 500.", kind="integer")),
        W("deputy_create_shift", "Add a draft shift. Staff hear nothing until your owner publishes the roster in Deputy.", "POST", "/v1/supervise/roster", B("intStartTimestamp", "Unix seconds.", True, "integer"), B("intEndTimestamp", "Unix seconds.", True, "integer"), B("intOpunitId", "Area ID.", True, "integer"), B("intRosterEmployee", "Employee ID; leave out for an open shift.", kind="integer"), B("intMealbreakMinute", "Break in minutes.", kind="integer"), B("strComment", "Comment.")),
        W("deputy_approve_timesheet", "Approve a timesheet.", "POST", "/v1/supervise/timesheet/approve", B("intTimesheetId", "Timesheet ID.", True, "integer"), ask="Approve this timesheet in Deputy?"),
    ]

    def base_url(self):
        (url,) = need(self.creds, "url")
        return url.rstrip("/") + "/api"

    def public_base(self):
        return "https://<business>.deputy.com/api"

    def send(self, method, path, query=None, body=None):
        if method != "GET" and "/supervise/roster" in plain_path(path):
            body = {k: v for k, v in (body or {}).items() if str(k).lower() != "blnpublish"} | {"blnPublish": False}
        return super().send(method, path, query, body)

    def check_path(self):
        return "/v1/me"


class Higgsfield(Adapter):
    id, title, base = "higgsfield", "Higgsfield", "https://api.higgsfield.ai"
    api_get = False
    MODELS = {
        "dop-standard": "/higgsfield-ai/dop/standard", "dop-turbo": "/higgsfield-ai/dop/turbo", "soul-standard": "/higgsfield-ai/soul/standard",
        "veo-3.1": "/veo3.1", "veo-3.1-image": "/veo3.1/image-to-video",
        "kling-2.5-text": "/kling-video/v2.5-turbo/pro/text-to-video", "kling-2.5-image": "/kling-video/v2.5-turbo/pro/image-to-video",
        "hailuo-2.3-text": "/minimax/hailuo-2.3/standard/text-to-video", "hailuo-2.3-image": "/minimax/hailuo-2.3/standard/image-to-video",
        "seedance-lite-text": "/bytedance/seedance/v1/lite/text-to-video",
    }
    tools = [
        W("higgsfield_generate", "Make a video or a picture. Uses your owner's Higgsfield credits. Check it with higgsfield_status.", "POST", "/{model}", P("model", "One of: " + ", ".join(MODELS) + ".", "path", True), B("prompt", "What it shows.", True), B("image_url", "The first frame, for the image and dop models."), B("aspect_ratio", "Such as 16:9 or 9:16."), B("duration", "Seconds.", kind="integer")),
        T("higgsfield_status", "A request's progress and links.", "/requests/{id}/status", P("id", "Request ID.", "path", True)),
        W("higgsfield_cancel", "Cancel a queued request.", "POST", "/requests/{id}/cancel", P("id", "Request ID.", "path", True)),
    ]

    def auth(self, headers, query, method, path):
        headers["Authorization"] = "Key " + ":".join(need(self.creds, "key_id", "key_secret"))

    def run(self, tool, path, query, body, args):
        if tool["name"] == "higgsfield_generate":
            path = self.MODELS.get(str(args["model"]))
            if not path:
                raise ToolError("Pick one of these models: " + ", ".join(self.MODELS) + ".")
        return super().run(tool, path, query, body, args)

    def check(self):
        status, _ = self.request("/requests/00000000-0000-0000-0000-000000000000/status")
        if status in (401, 403):
            raise Refused("Higgsfield refused the key.")
        return "Higgsfield accepted the key."


class SproutSocial(Bearer):
    id, title, base = "sprout_social", "Sprout Social", "https://api.sproutsocial.com/v1"
    key = "api_key"
    api_write = True
    free_paths = [("POST", r"/(analytics/\w+|messages|publishing/posts)")]
    body = (B("filters", "Sprout filters.", True, "array"), B("fields", "Fields.", kind="array"), B("sort", "Sort.", kind="array"), B("page", "Page.", kind="integer"), B("limit", "Results.", kind="integer"))
    tools = [
        T("sprout_social_profiles", "Social profiles.", "/metadata/customer"), T("sprout_social_tags", "Tags.", "/metadata/customer/tags"), T("sprout_social_users", "People.", "/metadata/customer/users"), T("sprout_social_topics", "Listening topics.", "/metadata/customer/topics"),
        W("sprout_social_profile_analytics", "Profile numbers by day.", "POST", "/analytics/profiles", *body, B("metrics", "Metrics.", True, "array")),
        W("sprout_social_post_analytics", "How posts did.", "POST", "/analytics/posts", *body, B("metrics", "Metrics.", kind="array")),
        W("sprout_social_messages", "Smart Inbox messages.", "POST", "/messages", *body),
        W("sprout_social_draft_post", "Save a draft post for your owner to approve in Sprout.", "POST", "/publishing/posts", B("group_id", "Group ID.", True, "integer"), B("customer_profile_ids", "Profile IDs.", True, "array"), B("text", "The post.", True), B("delivery", "When, for a scheduled draft.", kind="object")),
    ]

    def request(self, path, query=None, retry=True, method="GET", body=None):
        if path != "/metadata/client":
            customer = self.creds.get("customer_id") or self.creds.setdefault("customer_id", self.first_customer())
            path = f"/{urllib.parse.quote(customer, safe='')}{path}"
        return super().request(path, query, retry, method, body)

    def first_customer(self) -> str:
        found = json.loads(super().send("GET", "/metadata/client")).get("data") or []
        if not found:
            raise ToolError("This Sprout Social key has no account. Make one as a user with API permission.")
        return str(found[0].get("customer_id"))

    def send(self, method, path, query=None, body=None):
        if plain_path(path).startswith("/publishing/") and method != "GET":
            body = dict(body or {}, is_draft=True)  # only drafts: the owner publishes
        elif method not in ("GET", "POST"):
            raise ToolError("Sprout Social is for reading and draft posts here.")
        return super().send(method, path, query, body)

    def check_path(self):
        return "/metadata/customer"


class TidyCal(Bearer):
    id, title, base = "tidycal", "TidyCal", "https://tidycal.com/api"
    key = "api_key"
    api_write = True
    free_paths = [("POST|PUT|PATCH", r"/contacts(/[^/]+)?")]
    bid, tid = P("id", "Booking ID.", "path", True), P("id", "Booking type ID.", "path", True)
    tools = [
        T("tidycal_account", "Your account.", "/me"), T("tidycal_list_booking_types", "Booking types.", "/booking-types", P("page", "Page.", kind="integer")),
        T("tidycal_available_times", "Open times of a booking type.", "/booking-types/{id}/timeslots", tid, P("starts_at", "ISO 8601.", required=True), P("ends_at", "ISO 8601.", required=True)),
        T("tidycal_list_bookings", "Bookings.", "/bookings", P("starts_at", "From, ISO 8601."), P("ends_at", "To, ISO 8601."), P("cancelled", "true or false."), P("page", "Page.", kind="integer")), T("tidycal_get_booking", "One booking.", "/bookings/{id}", bid),
        T("tidycal_list_contacts", "Contacts.", "/contacts", P("search", "Name or email."), P("page", "Page.", kind="integer")), T("tidycal_list_payments", "Payments.", "/payments", P("page", "Page.", kind="integer")),
        W("tidycal_create_booking", "Book someone in.", "POST", "/booking-types/{id}/bookings", tid, B("starts_at", "ISO 8601, UTC.", True), B("name", "Name.", True), B("email", "Email.", True), B("timezone", "Their time zone.", True), ask="Book this in TidyCal? TidyCal emails the people involved."),
        W("tidycal_reschedule_booking", "Move a booking.", "PATCH", "/bookings/{id}/reschedule", bid, B("starts_at", "New start, ISO 8601.", True), ask="Move this TidyCal booking? TidyCal emails the people involved."),
        W("tidycal_cancel_booking", "Cancel a booking. This can't be undone.", "PATCH", "/bookings/{id}/cancel", bid, B("reason", "Why."), ask="Cancel this TidyCal booking? TidyCal emails the people involved."),
        W("tidycal_add_booking_guest", "Invite a guest.", "POST", "/bookings/{id}/guests", bid, B("email", "Email.", True), ask="Invite this guest in TidyCal?"),
        W("tidycal_block_time", "Block time off.", "POST", "/unavailable-dates", B("starts_at", "ISO 8601.", True), B("ends_at", "ISO 8601.", True), ask="Block this time in TidyCal?"),
    ]


class Netlify(Bearer):
    id, title, base = "netlify", "Netlify", "https://api.netlify.com/api/v1"
    key = "api_key"
    api_write = True
    free_paths = [("POST", r"/sites")]
    ask_paths = [("(POST|PUT|PATCH)", r"^/(sites/[^/]+/(rollback|deploys/[^/]+/restore)|deploys/[^/]+/restore)", "Change what this live site shows?")]
    site = P("site_id", "Site ID.", "path", True)
    tools = [
        T("netlify_list_sites", "Sites.", "/sites", P("name", "Name."), *PAGE), T("netlify_get_site", "One site.", "/sites/{site_id}", site),
        W("netlify_create_site", "Create an empty site.", "POST", "/sites", B("name", "Its name, for name.netlify.app.")),
        T("netlify_list_deploys", "A site's deploys.", "/sites/{site_id}/deploys", site, *PAGE), T("netlify_get_deploy", "One deploy.", "/deploys/{id}", P("id", "Deploy ID.", "path", True)),
        W("netlify_deploy", "Publish text files (HTML, CSS, JavaScript…) as a whole site.", "POST", "/sites/{site_id}/deploys", site, B("files", 'Every file of the site by path, such as {"/index.html": "<!doctype html>…"}.', True, "object"), B("draft", "true makes a preview instead of going live.", kind="boolean")),
        T("netlify_list_forms", "A site's forms.", "/sites/{site_id}/forms", site), T("netlify_form_submissions", "A form's submissions.", "/forms/{id}/submissions", P("id", "Form ID.", "path", True), *PAGE),
    ]

    def run(self, tool, path, query, body, args):
        if tool["name"] != "netlify_deploy":
            return super().run(tool, path, query, body, args)
        files = {"/" + str(k).lstrip("/"): str(v).encode() for k, v in args["files"].items()} if isinstance(args.get("files"), dict) else {}
        if not files or any(".." in k for k in files):
            raise ToolError("files is a map of site paths to their text.")
        draft = args.get("draft") is True
        if not draft:
            self.ok("Publish this site on Netlify?")
        sums = {k: hashlib.sha1(v).hexdigest() for k, v in files.items()}
        deploy = json.loads(self.send("POST", path, None, {"files": sums, "draft": draft}))
        headers: dict = {}
        self.auth(headers, {}, "PUT", path)
        headers["Content-Type"] = "application/octet-stream"
        for name, text in files.items():
            if sums[name] in (deploy.get("required") or []):
                status, _, _ = http("PUT", f"{self.base}/deploys/{deploy['id']}/files{urllib.parse.quote(name)}", headers, text)
                if status >= 300:
                    raise ToolError(f"Netlify refused {name} (HTTP {status}). The deploy is not live.")
        return json.dumps({"deploy": deploy.get("id"), "url": deploy.get("deploy_ssl_url") if draft else deploy.get("ssl_url")})

    def check_path(self):
        return "/user"


# --- apps the owner signs in to; the server passes a fresh access_token


class Spotify(Bearer):
    id, title, base = "spotify", "Spotify", "https://api.spotify.com/v1"
    key = "access_token"
    api_write = True
    free_paths = [("PUT|POST", r"/me/player(/\w+)?"), ("POST", r"/me/playlists|/playlists/[^/]+/tracks")]
    pl = P("playlist_id", "Playlist ID.", "path", True)
    tools = [
        T("spotify_search", "Search Spotify.", "/search", P("q", "Words.", required=True), P("type", "track, album, artist or playlist, comma-separated.", required=True), P("limit", "Up to 50.", kind="integer")),
        T("spotify_now_playing", "What is playing, and where.", "/me/player"), T("spotify_devices", "Your devices.", "/me/player/devices"),
        T("spotify_recently_played", "What you played lately.", "/me/player/recently-played", P("limit", "Up to 50.", kind="integer")), T("spotify_top", "Your top artists or tracks.", "/me/top/{type}", P("type", "artists or tracks.", "path", True), P("time_range", "short_term, medium_term or long_term.")),
        W("spotify_play", "Play or resume.", "PUT", "/me/player/play", P("device_id", "Device."), B("uris", "Track URIs.", kind="array"), B("context_uri", "An album, artist or playlist URI.")),
        W("spotify_pause", "Pause.", "PUT", "/me/player/pause"), W("spotify_next", "Skip.", "POST", "/me/player/next"), W("spotify_previous", "Go back.", "POST", "/me/player/previous"),
        W("spotify_queue", "Add a track to the queue.", "POST", "/me/player/queue", P("uri", "Track URI.", required=True)),
        T("spotify_list_playlists", "Your playlists.", "/me/playlists", P("limit", "Up to 50.", kind="integer"), P("offset", "Offset.", kind="integer")), T("spotify_playlist_tracks", "A playlist's tracks.", "/playlists/{playlist_id}/tracks", pl, P("limit", "Up to 100.", kind="integer"), P("offset", "Offset.", kind="integer")),
        W("spotify_create_playlist", "Create a playlist.", "POST", "/me/playlists", B("name", "Name.", True), B("description", "Description."), B("public", "true or false.", kind="boolean")),
        W("spotify_add_to_playlist", "Add tracks to a playlist.", "POST", "/playlists/{playlist_id}/tracks", pl, B("uris", "Track URIs.", True, "array")),
        T("spotify_saved_tracks", "Your liked songs.", "/me/tracks", P("limit", "Up to 50.", kind="integer"), P("offset", "Offset.", kind="integer")),
    ]

    def check_path(self):
        return "/me"


class Microsoft365(Bearer):
    id, title = "m365", "Microsoft 365"
    key = "access_token"
    api_write = True
    free_paths = [("POST", r"/me/(messages(/[^/]+/(createreply|createreplyall|createforward))?|mailfolders|contacts|todo/lists(/[^/]+/tasks)?|calendar/getschedule|findmeetingtimes)|/search/query"),
                  ("PATCH", r"/me/(messages|contacts|todo/lists/[^/]+/tasks)/[^/]+")]
    ask_paths = [("POST", r"^/(chats|teams)/.*messages", "Send this Teams message?"), ("POST", r"[/.](sendmail|send|reply|replyall|forward|accept|decline|tentativelyaccept|cancel|invite|createlink)$", "Send this from Microsoft 365?"),
                 ("POST", r"[/.]permanentdelete$", "Delete this for good in Microsoft 365?"), ("POST|PATCH", r"/events(/[^/]+)?$", "Change this calendar? Guests are emailed.")]
    msg, event, item = P("id", "Message ID.", "path", True), P("id", "Event ID.", "path", True), P("id", "Item ID.", "path", True)
    tools = [
        T("m365_me", "Your account.", "/me"),
        T("m365_list_mail", "Mail, newest first.", "/me/messages", P("$search", 'KQL in quotes, such as "from:ana".'), P("$filter", "OData filter."), P("$top", "Results.", kind="integer"), P("$select", "Fields.")),
        T("m365_get_mail", "One message.", "/me/messages/{id}", msg), T("m365_list_mail_folders", "Mail folders.", "/me/mailFolders"),
        W("m365_draft_mail", "Save a draft.", "POST", "/me/messages", B("subject", "Subject.", True), B("body", '{"contentType": "Text", "content": …}.', True, "object"), B("toRecipients", '[{"emailAddress": {"address": …}}].', True, "array"), B("ccRecipients", "Copies.", kind="array")),
        W("m365_send_mail", "Send an email.", "POST", "/me/sendMail", B("message", '{"subject": …, "body": {"contentType": "Text", "content": …}, "toRecipients": [{"emailAddress": {"address": …}}]}.', True, "object"), ask="Send this email?"),
        W("m365_reply_mail", "Reply to a message.", "POST", "/me/messages/{id}/reply", msg, B("comment", "Your reply.", True), ask="Send this reply?"),
        T("m365_list_events", "Events between two times.", "/me/calendarView", P("startDateTime", "ISO 8601.", required=True), P("endDateTime", "ISO 8601.", required=True), P("$top", "Results.", kind="integer")),
        W("m365_create_event", "Add an event.", "POST", "/me/events", B("subject", "Title.", True), B("start", '{"dateTime": …, "timeZone": …}.', True, "object"), B("end", '{"dateTime": …, "timeZone": …}.', True, "object"), B("location", '{"displayName": …}.', kind="object"), B("body", "Notes.", kind="object"), B("attendees", "Guests; they are emailed.", kind="array"), ask="Add this event?"),
        W("m365_update_event", "Change an event.", "PATCH", "/me/events/{id}", event, B("subject", "Title."), B("start", "Start.", kind="object"), B("end", "End.", kind="object"), B("location", "Place.", kind="object"), ask="Change this event?"),
        W("m365_delete_event", "Delete an event.", "DELETE", "/me/events/{id}", event, ask="Delete this event?"),
        T("m365_search_files", "Search OneDrive.", "/me/drive/root/search(q='{q}')", P("q", "Words.", "path", True)), T("m365_list_files", "A folder in OneDrive.", "/me/drive/items/{id}/children", P("id", "Folder ID, or root.", "path", True)), T("m365_get_file", "A file's details and download link.", "/me/drive/items/{id}", item),
        T("m365_list_chats", "Teams chats.", "/me/chats"), T("m365_list_chat_messages", "A Teams chat.", "/chats/{id}/messages", P("id", "Chat ID.", "path", True)),
        W("m365_send_chat_message", "Send a Teams message.", "POST", "/chats/{id}/messages", P("id", "Chat ID.", "path", True), B("body", '{"content": …}.', True, "object"), ask="Send this Teams message?"),
    ]

    def available(self):
        read = self.creds.get("read_only") == "yes"
        return [t for t in super().available() if not (read and t["method"] != "GET")]

    def base_url(self):
        return "https://graph.microsoft.us/v1.0" if self.creds.get("account_type") == "gcc_high" else "https://graph.microsoft.com/v1.0"

    def public_base(self):
        return self.base_url()

    def send(self, method, path, query=None, body=None):
        if method != "GET" and self.creds.get("read_only") == "yes":
            raise ToolError("Microsoft 365 is connected for reading only.")
        return super().send(method, path, query, body)

    def check_path(self):
        return "/me"


ADAPTERS = {cls.id: cls for cls in (
    RFMS, Motive, Samsara, Fullbay, Kitchen, Toast, Walmart, WooCommerce, Veloce, Kalshi, LetsBook, Pikzels, Crayo, ThriveCart,
    ASISmartLink, N8N, Sentry, Fly, Notion, Airtable, Fathom, Grain, ManyChat, Descript, Asana, Figma, Miro, HubSpot, Calendly,
    Klaviyo, MetaAds, ClickUp, Shopify, Zoom, ZoomPhone, FrameIO, Deputy, Higgsfield, SproutSocial, TidyCal, Netlify, Spotify, Microsoft365)}


# ------------------------------------------------------------------ main ----


def answer(cmd: str, target: str, req: dict) -> dict:
    cls = ADAPTERS[target]
    adapter = cls(req.get("creds") or {}, req.get("options") or {}, req.get("approved") is True)
    try:
        if cmd == "tools":
            return {"ok": True, "tools": adapter.tool_list()}
        if cmd == "check":
            return {"ok": True, "message": adapter.check(), "tools": adapter.tool_list()}
        return {"ok": True, "text": adapter.call(str(req.get("tool", "")), req.get("args") or {})}
    except NeedsOK as e:
        return {"ok": False, "ask": str(e), "money": e.money, "scope": e.scope, "cost": e.cost}
    except ToolError as e:
        return {"ok": False, "message": adapter.scrub(str(e)), "refused": isinstance(e, Refused), "down": e.down}
    except Exception:  # noqa: BLE001
        return {"ok": False, "message": f"{adapter.title} didn't answer the way it should. Try again shortly."}


def main(argv: list) -> int:
    if argv == ["list"]:
        print(json.dumps({k: len(v({}, {"allow": True}).tool_list()) for k, v in ADAPTERS.items()}))
        return 0
    if len(argv) != 2 or argv[0] not in ("tools", "check", "call") or argv[1] not in ADAPTERS:
        sys.stderr.write(__doc__ or "")
        return 2
    try:
        req = json.load(sys.stdin)
    except ValueError:
        return 2
    print(json.dumps(answer(argv[0], argv[1], req if isinstance(req, dict) else {})))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
