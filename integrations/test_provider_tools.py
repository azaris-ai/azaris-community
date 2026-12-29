"""Offline tests for provider_tools.py. Run: python3 -m unittest integrations/test_provider_tools.py"""

import base64
import hashlib
import importlib.util
import json
import subprocess
import sys
import unittest
from pathlib import Path
from unittest import mock

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / "provider_tools.py"
spec = importlib.util.spec_from_file_location("provider_tools", SCRIPT)
pt = importlib.util.module_from_spec(spec)
spec.loader.exec_module(pt)


class Headers(dict):
    def get(self, k, default=None):
        for key, v in self.items():
            if key.lower() == k.lower():
                return v
        return default


class FakeHTTP:
    """Records requests and replays scripted (status, headers, body) answers."""

    def __init__(self, *answers):
        self.answers = list(answers)
        self.calls = []

    def __call__(self, method, url, headers=None, body=None, timeout=30, public_check=False):
        self.calls.append({"method": method, "url": url, "headers": dict(headers or {}), "body": body, "public_check": public_check})
        status, hdrs, data = self.answers.pop(0) if len(self.answers) > 1 else self.answers[0]
        return status, Headers(hdrs), data if isinstance(data, bytes) else json.dumps(data).encode()


class AdapterCatalog(unittest.TestCase):
    def test_every_adapter_lists_unique_tools(self):
        names = set()
        for pid, cls in pt.ADAPTERS.items():
            for tool in cls({}, {"allow": True}).tool_list():
                self.assertTrue(tool["name"].startswith(pid.split("_")[0]), tool["name"])
                self.assertNotIn(tool["name"], names)
                names.add(tool["name"])
                self.assertEqual(tool["inputSchema"]["type"], "object")
                self.assertIn(tool["annotations"]["readOnlyHint"], (True, False))

    def test_every_path_parameter_is_in_the_path(self):
        for pid, cls in pt.ADAPTERS.items():
            for t in cls.tools:
                in_path = {p["name"] for p in t["params"] if p["in"] == "path"}
                self.assertEqual(in_path, {h for h in pt.re.findall(r"{(\w+)}", t["path"])} - {"guid"}, (pid, t["name"]))

    def test_escape_hatch_rejects_unsafe_paths(self):
        a = pt.Motive({"api_key": "k" * 10})
        for bad in ("v1/x", "/v1/../admin", "//evil.com/x", "https://evil.com", "/v1/x?y=1", "/v1/\nx"):
            with self.assertRaises(pt.ToolError, msg=bad):
                a.validate_path(bad)
        self.assertEqual(a.validate_path("/v1/vehicles"), "/v1/vehicles")

    def test_rfms_and_walmart_allow_lists(self):
        r = pt.RFMS({})
        r.validate_path("/order/123")
        with self.assertRaises(pt.ToolError):
            r.validate_path("/order/123/delete")
        w = pt.Walmart({})
        w.validate_path("/v3/orders")
        with self.assertRaises(pt.ToolError):
            w.validate_path("/v3/token")
        t = pt.Toast({})
        with self.assertRaises(pt.ToolError):
            t.validate_path("/authentication/v1/authentication/login")


class AdapterAuth(unittest.TestCase):
    def run_call(self, cls, creds, tool, args, *answers):
        fake = FakeHTTP(*answers)
        with mock.patch.object(pt, "http", fake):
            out = cls(creds).call(tool, args)
        return fake, out

    def test_motive_header_and_query(self):
        fake, out = self.run_call(pt.Motive, {"api_key": "motive-key-1"}, "motive_list_vehicles", {"per_page": 5}, (200, {}, {"vehicles": []}))
        self.assertEqual(fake.calls[0]["headers"]["X-API-Key"], "motive-key-1")
        self.assertEqual(fake.calls[0]["url"], "https://api.gomotive.com/v1/vehicles?per_page=5")
        self.assertEqual(fake.calls[0]["method"], "GET")
        self.assertIn("vehicles", out)

    def test_samsara_region(self):
        fake, _ = self.run_call(pt.Samsara, {"token": "samsara_api_x", "region": "eu"}, "samsara_list_tags", {}, (200, {}, {}))
        self.assertTrue(fake.calls[0]["url"].startswith("https://api.eu.samsara.com/tags"))
        self.assertEqual(fake.calls[0]["headers"]["Authorization"], "Bearer samsara_api_x")

    def test_user_host_adapters_check_public_hosts(self):
        fake, _ = self.run_call(pt.Kitchen, {"url": "https://firm.kitchen.co", "token": "kitchen-token"}, "kitchen_get_conversation", {"id": "c/1"}, (200, {}, {}))
        self.assertEqual(fake.calls[0]["url"], "https://firm.kitchen.co/api/conversations/c%2F1")
        self.assertTrue(fake.calls[0]["public_check"])

    def test_woocommerce_falls_back_to_query_auth(self):
        fake, _ = self.run_call(pt.WooCommerce, {"url": "https://shop.example.com", "consumer_key": "ck_123456", "consumer_secret": "cs_123456"},
                                "woocommerce_list_orders", {}, (401, {}, {}), (200, {}, []))
        self.assertTrue(fake.calls[0]["headers"]["Authorization"].startswith("Basic "))
        self.assertIn("consumer_key=ck_123456", fake.calls[1]["url"])

    def test_rfms_session_then_basic_token(self):
        fake, _ = self.run_call(pt.RFMS, {"store_queue": "store-q", "api_key": "rfms-key-1"}, "rfms_list_statuses", {},
                                (200, {}, {"authorized": True, "sessionToken": "sess-123456"}), (200, {}, []))
        self.assertEqual(fake.calls[0]["method"], "POST")
        self.assertEqual(fake.calls[0]["headers"]["Authorization"], "Basic " + base64.b64encode(b"store-q:rfms-key-1").decode())
        self.assertEqual(fake.calls[1]["headers"]["Authorization"], "Basic " + base64.b64encode(b"store-q:sess-123456").decode())

    def test_toast_login_and_restaurant_header(self):
        creds = {"client_id": "cid", "client_secret": "toast-secret", "restaurant_guid": "guid-1"}
        fake, _ = self.run_call(pt.Toast, creds, "toast_employees", {}, (200, {}, {"token": {"accessToken": "tok-abcdef"}}), (200, {}, []))
        self.assertEqual(json.loads(fake.calls[0]["body"])["userAccessType"], "TOAST_MACHINE_CLIENT")
        self.assertEqual(fake.calls[1]["headers"]["Toast-Restaurant-External-ID"], "guid-1")
        self.assertEqual(fake.calls[1]["headers"]["Authorization"], "Bearer tok-abcdef")

    def test_walmart_token_headers(self):
        fake, _ = self.run_call(pt.Walmart, {"client_id": "wid", "client_secret": "wsecret"}, "walmart_list_items", {},
                                (200, {}, {"access_token": "wm-token-1"}), (200, {}, {}))
        self.assertEqual(fake.calls[0]["body"], b"grant_type=client_credentials")
        self.assertEqual(fake.calls[1]["headers"]["WM_SEC.ACCESS_TOKEN"], "wm-token-1")

    def test_fullbay_token_is_sha1_of_key_date_ip(self):
        a = pt.Fullbay({"api_key": "fb-key-123"})
        a.ip = "203.0.114.7"
        fake = FakeHTTP((200, {}, {"status": "SUCCESS"}))
        with mock.patch.object(pt, "http", fake):
            a.call("fullbay_get_invoices", {"startDate": "2026-12-01", "endDate": "2026-12-02"})
        q = dict(p.split("=", 1) for p in fake.calls[0]["url"].split("?", 1)[1].split("&"))
        self.assertIn(q["token"], [hashlib.sha1(("fb-key-123" + d + "203.0.114.7").encode()).hexdigest() for d in _days()])
        self.assertEqual(q["key"], "fb-key-123")

    def test_fly_uses_flyv1_for_macaroons_and_hides_env(self):
        fake, out = self.run_call(pt.Fly, {"token": "FlyV1 fm2_abc,fm2_def"}, "fly_list_machines", {"app": "web"},
                                  (200, {}, [{"id": "m1", "config": {"env": {"SECRET": "x"}}}]))
        self.assertTrue(fake.calls[0]["headers"]["Authorization"].startswith("FlyV1 fm2_"))
        self.assertNotIn("SECRET", out)

    def test_errors_are_scrubbed(self):
        a = pt.Motive({"api_key": "motive-key-SECRET"})
        with mock.patch.object(pt, "http", FakeHTTP((500, {}, b"bad key motive-key-SECRET"))):
            with self.assertRaises(pt.ToolError) as ctx:
                a.call("motive_list_vehicles", {})
        self.assertNotIn("motive-key-SECRET", str(ctx.exception))
        self.assertIn("[redacted]", str(ctx.exception))

    def test_missing_credentials(self):
        with self.assertRaises(pt.ToolError):
            pt.Crayo({}).call("crayo_account", {})


def _days():
    import datetime as dt
    now = dt.datetime.now(dt.timezone.utc)
    return {(now + dt.timedelta(hours=h)).strftime("%Y-%m-%d") for h in (-6, 0, -5)}


class PublicHosts(unittest.TestCase):
    def test_private_hosts_are_refused(self):
        for host in ("localhost", "10.0.0.1", "router.local", "intranet"):
            with self.assertRaises(pt.ToolError):
                pt.require_public_host(host)
        with mock.patch.object(pt.socket, "getaddrinfo", return_value=[(0, 0, 0, "", ("192.168.1.2", 443))]):
            with self.assertRaises(pt.ToolError):
                pt.require_public_host("rebind.example.com")
        with mock.patch.object(pt.socket, "getaddrinfo", return_value=[(0, 0, 0, "", ("93.184.216.34", 443))]):
            pt.require_public_host("example.com")

    def test_http_refuses_plain_http(self):
        with self.assertRaises(pt.ToolError):
            pt.http("GET", "http://example.com/")


class Writes(unittest.TestCase):
    def call(self, cls, creds, tool, args, *answers, approved=True, options=None):
        fake = FakeHTTP(*(answers or [(200, {}, {})]))
        with mock.patch.object(pt, "http", fake):
            cls(creds, options, approved).call(tool, args)
        return fake.calls

    def test_nothing_is_sent_before_the_owner_says_yes(self):
        cases = [
            (pt.LetsBook, "letsbook_cancel_booking", {"id": "b1", "reason": "storm"}),
            (pt.Crayo, "crayo_autoclip", {"asset_id": "a", "clip_count": 2}),
            (pt.Calendly, "calendly_cancel_event", {"event": "e"}),
            (pt.Calendly, "calendly_api_request", {"method": "POST", "path": "/scheduled_events/e/cancellation", "body": {}}),
            (pt.Notion, "notion_api_request", {"method": "DELETE", "path": "/blocks/b"}),
            (pt.TidyCal, "tidycal_block_time", {"starts_at": "a", "ends_at": "b"}),
            (pt.Microsoft365, "m365_api_request", {"method": "POST", "path": "/me/sendMail", "body": {}}),
            (pt.Netlify, "netlify_deploy", {"site_id": "s", "files": {"/index.html": "x"}}),
            (pt.Shopify, "shopify_graphql", {"query": "mutation { orderCancel(orderId: 1) { job { id } } }"}),
            (pt.ManyChat, "manychat_api_request", {"method": "POST", "path": "/fb/sending/sendFlow", "body": {}}),
        ]
        creds = {"token": "t" * 10, "api_key": "k" * 10, "access_token": "a" * 10, "store_domain": "s.myshopify.com", "read_only": "no"}
        for cls, tool, args in cases:
            fake = FakeHTTP((200, {}, {}))
            with mock.patch.object(pt, "http", fake), self.assertRaises(pt.NeedsOK, msg=tool):
                cls(creds).call(tool, args)
            self.assertEqual(fake.calls, [], tool)

    def test_another_spelling_of_a_path_is_not_a_way_around(self):
        creds = {"token": "t" * 10, "api_key": "k" * 10, "access_token": "a" * 10, "store_domain": "s.myshopify.com", "read_only": "no", "url": "https://b.au.deputy.com"}
        asks = [
            *((pt.Microsoft365, "POST", p) for p in ("/me/sendMail/", "/me/sendmail", "/me/microsoft.graph.sendMail", "/users/u/sendMail", "/me/events", "/me/calendars/1/events/", "/me/messages/1/permanentDelete", "/me/messages/1/move", "/something/new")),
            (pt.Microsoft365, "PATCH", "/me/events/1"), (pt.HubSpot, "POST", "/crm/v3/objects/contacts/batch/Archive"), (pt.Klaviyo, "POST", "/Campaign-Send-Jobs/"), (pt.Shopify, "POST", "/orders/1/Cancel.json"),
            (pt.Deputy, "POST", "/v1/supervise/roster"), (pt.Notion, "PATCH", "/users/1"), (pt.TidyCal, "PATCH", "/bookings/1/cancel"),
        ]
        refused = [(pt.Microsoft365, "/me/send%4Dail"), (pt.Microsoft365, "/%24batch"), (pt.HubSpot, "/batch/%61rchive"), (pt.Klaviyo, "/campaign%2Dsend%2Djobs"), (pt.Shopify, "/orders/1/%63ancel.json"),
                   (pt.Deputy, "/%76%31/supervise/roster/%70ublish"), (pt.Deputy, "/v1/supervise/roster/PUBLISH"), (pt.Microsoft365, "/me/./sendMail"), (pt.Microsoft365, "/me/x%2FsendMail"), (pt.Microsoft365, "/me/x%2"), (pt.Microsoft365, "/me/x\ny")]
        for cls, method, path in asks:
            fake = FakeHTTP((200, {}, {}))
            with mock.patch.object(pt, "http", fake), self.assertRaises(pt.NeedsOK, msg=path):
                cls(creds).call(cls.id + "_api_request", {"method": method, "path": path, "body": {}})
            self.assertEqual(fake.calls, [])
        for cls, path in refused:
            with self.assertRaises(pt.ToolError, msg=path):
                self.call(cls, creds, cls.id + "_api_request", {"method": "POST", "path": path, "body": {}})
        for args in ({"path": "/items", "params": {"_method": "DELETE"}}, {"method": "POST", "path": "/items", "body": {"X-HTTP-Method-Override": "DELETE"}}):
            with self.assertRaises(pt.ToolError, msg=args):
                self.call(pt.HubSpot, creds, "hubspot_api_request", args)
        # A value can't turn a tool that runs by itself into another call.
        with self.assertRaises(pt.ToolError):
            self.call(pt.HubSpot, creds, "hubspot_create", {"object": "contacts/batch/archive", "properties": {}})
        # Lookups and everyday changes still run.
        for cls, method, path in ((pt.Notion, "POST", "/databases/1a/query"), (pt.HubSpot, "POST", "/crm/v3/objects/contacts/search"), (pt.Microsoft365, "GET", "/me/events"), (pt.Asana, "PUT", "/tasks/12")):
            self.assertEqual(len(self.call(cls, creds, cls.id + "_api_request", {"method": method, "path": path, "body": {}}, approved=False)), 1)
        with self.assertRaises(pt.NeedsOK):
            self.call(pt.Notion, creds, "notion_update_page", {"page_id": "p", "properties": {}, "params": {"archived": True}}, approved=False)

    def test_a_lasting_yes_covers_one_kind_of_call(self):
        def scope(cls, path):
            with self.assertRaises(pt.NeedsOK) as ctx:
                cls({"token": "t" * 9, "access_token": "a" * 9}).call(cls.id + "_api_request", {"method": "POST", "path": path, "body": {}})
            return ctx.exception.scope
        self.assertEqual(scope(pt.Microsoft365, "/me/messages/AAk1/move"), scope(pt.Microsoft365, "/me/messages/BBk2/move/"))
        self.assertNotEqual(scope(pt.Microsoft365, "/me/messages/AAk1/move"), scope(pt.Microsoft365, "/me/messages/AAk1/other"))

    def test_shopify_mutations_are_read_like_shopify_reads_them(self):
        for text, found in {
            'mutation { tagsAdd(id:"#", tags:"x") { node { id } } orderCancel(orderId:"1", refund:true) { job { id } } }': ["tagsAdd", "orderCancel"],
            'query A($a: String = "#") { shop { name } } mutation B { productDelete(input: {id: "1"}) { userErrors { message } } }': ["productDelete"],
            'mutation { tagsAdd: orderCancel(orderId: 1) { job { id } } }': ["orderCancel"],
            'mutation { x(a: """ " \\""" # """) { id } # orderCancel\n refundCreate { id } }': ["x", "refundCreate"],
            '"""about""" mutation M { giftCardCreate { id } }': ["giftCardCreate"],
            'fragment F on Mutation { orderCancel { id } } mutation { ...F }': ["orderCancel", "..."],
            'mutation { ... on Mutation { orderCancel { id } } }': ["...", "Mutation"],
            'mutation M($i: I = {a: [1]}) @x(y: {}) { tagsAdd(i: $i) @include(if: true) { mutation } }': ["tagsAdd"],
            '{ orders(query: "mutation { a }") { mutation } } # mutation { b }': [],
            'subscription { x }': [],
        }.items():
            self.assertEqual(pt.graphql_changes(text), found, text)
        for text in ('mutation { a("', "mutation { a(", "}", "extend type X { a }", "mutation { a ; }"):
            with self.assertRaises(pt.ToolError, msg=text):
                pt.graphql_changes(text)
        creds = {"store_domain": "s.myshopify.com", "access_token": "a" * 9, "read_only": "no"}
        hidden = 'mutation { tagsAdd(id:"#", tags:"x") { node { id } } orderCancel(orderId:"1", refund:true) { job { id } } }'
        for name, args in (("shopify_graphql", {"query": hidden}), ("shopify_api_request", {"method": "POST", "path": "/GraphQL.json/", "body": {"query": hidden}})):
            with self.assertRaises(pt.NeedsOK) as ctx:
                self.call(pt.Shopify, creds, name, args, approved=False)
            self.assertTrue(ctx.exception.money)
        self.assertEqual(len(self.call(pt.Shopify, creds, "shopify_graphql", {"query": 'mutation { tagsAdd(id: 1, tags: "a") { node { id } } }'}, approved=False)), 1)
        with self.assertRaises(pt.ToolError):
            self.call(pt.Shopify, dict(creds, read_only="yes"), "shopify_graphql", {"query": 'query A($a: String = "#") { shop { name } } mutation B { productDelete { id } }', "params": {"operationName": "B"}})

    def test_a_refused_key_says_so(self):
        for status, refused in ((401, True), (403, False), (500, False)):
            with mock.patch.object(pt, "http", FakeHTTP((status, {}, {}))):
                out = pt.answer("call", "notion", {"creds": {"token": "t" * 9}, "tool": "notion_get_page", "args": {"page_id": "p"}})
            self.assertEqual((out["ok"], out["refused"]), (False, refused), status)

    def test_kalshi_orders_need_the_switch_and_book_on_the_yes_leg(self):
        key = {"key_id": "id-123456", "private_key": "x"}
        self.assertNotIn("kalshi_place_order", [t["name"] for t in pt.Kalshi(key).tool_list()])
        with self.assertRaises(pt.ToolError):
            pt.Kalshi(key, {}, True).call("kalshi_place_order", {"ticker": "T"})
        order = {"ticker": "T", "contract": "no", "action": "buy", "count": 3, "price": 0.4}
        with self.assertRaises(pt.NeedsOK) as ctx:
            pt.Kalshi(key, {"allow": True}).call("kalshi_place_order", order)
        self.assertEqual((ctx.exception.money, ctx.exception.cost), (True, 1.26))  # 3 at $0.40, and a fee of 6 cents
        with self.assertRaises(pt.NeedsOK) as ctx:
            pt.Kalshi(key, {"allow": True}).call("kalshi_place_order", dict(order, action="sell"))
        self.assertEqual(ctx.exception.cost, 0)
        for args, side, price in ((order, "ask", "0.6000"), (dict(order, contract="yes"), "bid", "0.4000"), (dict(order, action="sell"), "bid", "0.6000")):
            with mock.patch.object(pt.Kalshi, "auth", lambda *a: None):
                (call,) = self.call(pt.Kalshi, key, "kalshi_place_order", args, options={"allow": True})
            body = json.loads(call["body"])
            self.assertEqual((body["side"], body["price"], body["count"]), (side, price, "3.00"))
            self.assertEqual(body.get("reduce_only"), True if args["action"] == "sell" else None)
            self.assertEqual(body["time_in_force"], "immediate_or_cancel" if args["action"] == "sell" else "good_till_canceled")
            self.assertNotIn("expiration_time", body)
        with mock.patch.object(pt.Kalshi, "auth", lambda *a: None):
            (call,) = self.call(pt.Kalshi, dict(key, trade_mode="auto"), "kalshi_place_order", order, options={"allow": True})
        self.assertIn("expiration_time", json.loads(call["body"]))

    ORDER = {"order": {"purchaseOrderId": "P1", "shipNode": {"type": "SellerFulfilled"}, "orderLines": {"orderLine": [
        {"lineNumber": "1", "orderLineQuantity": {"amount": "2"}, "orderLineStatuses": {"orderLineStatus": [{"status": "Shipped", "statusQuantity": {"amount": "2"}}]},
         "charges": {"charge": [{"chargeType": "PRODUCT", "chargeAmount": {"currency": "USD", "amount": 20}, "tax": {"taxName": "Tax1", "taxAmount": {"amount": 1.6}}},
                                {"chargeType": "SHIPPING", "chargeAmount": {"currency": "USD", "amount": 5}, "tax": {"taxName": "ShipTax", "taxAmount": {"amount": 0.4}}}]},
         "refund": {"refundCharges": {"refundCharge": [{"charge": {"chargeType": "PRODUCT", "chargeAmount": {"amount": -5}, "tax": {"taxAmount": {"amount": -0.4}}}}]}}},
        {"lineNumber": "2", "orderLineQuantity": {"amount": "3"}, "orderLineStatuses": {"orderLineStatus": [{"status": "Acknowledged", "statusQuantity": {"amount": "3"}}]}}]}}}

    def walmart(self, tool, args, approved=True, order=None, *more):
        a = pt.Walmart({"client_id": "wid-1234", "client_secret": "wsecret"}, {"allow": True}, approved)
        a.token = "wm-token-1"
        fake = FakeHTTP((200, {}, order or self.ORDER), *more, (200, {}, {}))
        with mock.patch.object(pt, "http", fake):
            a.call(tool, args)
        return [json.loads(c["body"]) for c in fake.calls if c["method"] == "POST"]

    def test_a_walmart_refund_never_pays_more_than_is_left(self):
        args = {"purchaseOrderId": "P1", "reason": "damaged item", "lines": [{"line_number": "1", "product": 7.5, "shipping": 5}]}
        with self.assertRaises(pt.NeedsOK) as ctx:
            self.walmart("walmart_refund_order", args, False)
        self.assertEqual((str(ctx.exception), ctx.exception.money), ("Refund $13.50 on this Walmart order?", True))
        (body,) = self.walmart("walmart_refund_order", args)
        (line,) = body["orderRefund"]["orderLines"]["orderLine"]
        self.assertEqual(line["refunds"]["refund"][0]["refundCharges"]["refundCharge"], [
            {"refundReason": "DamagedItem", "charge": {"chargeType": "PRODUCT", "chargeName": "ItemPrice", "chargeAmount": {"currency": "USD", "amount": -7.5}, "tax": {"taxName": "Tax1", "taxAmount": {"currency": "USD", "amount": -0.6}}}},
            {"refundReason": "DamagedItem", "charge": {"chargeType": "SHIPPING", "chargeName": "Shipping", "chargeAmount": {"currency": "USD", "amount": -5}, "tax": {"taxName": "ShipTax", "taxAmount": {"currency": "USD", "amount": -0.4}}}}])
        for bad in ({"line_number": "1", "product": 16}, {"line_number": "2", "full": True}, {"line_number": "9", "full": True}, {"line_number": "1", "product": -3}, {"line_number": "1"}):
            with self.assertRaises(pt.ToolError, msg=bad):
                self.walmart("walmart_refund_order", dict(args, lines=[bad]))

    def test_walmart_orders_ship_and_cancel_only_what_is_open(self):
        ship = {"purchaseOrderId": "P1", "carrier": "fedex", "tracking_number": "77"}
        (body,) = self.walmart("walmart_ship_order", ship)
        (line,) = body["orderShipment"]["orderLines"]["orderLine"]
        status = line["orderLineStatuses"]["orderLineStatus"][0]
        self.assertEqual((line["lineNumber"], status["statusQuantity"]["amount"], status["trackingInfo"]["carrierName"]), ("2", "3", {"carrier": "FedEx"}))
        (body,) = self.walmart("walmart_cancel_order", {"purchaseOrderId": "P1", "reason": "SELLER_CANCEL_OUT_OF_STOCK", "lines": [{"line_number": "2", "quantity": 1}]})
        self.assertEqual(body["orderCancellation"]["orderLines"]["orderLine"][0]["orderLineStatuses"]["orderLineStatus"][0]["statusQuantity"]["amount"], "1")
        own = {"order": dict(self.ORDER["order"], shipNode={"type": "WFSFulfilled"})}
        for tool, args, order in (("walmart_ship_order", dict(ship, lines=[{"line_number": "2", "quantity": 4}]), None), ("walmart_ship_order", dict(ship, carrier="Bike"), None),
                                  ("walmart_acknowledge_order", {"purchaseOrderId": "P1"}, None), ("walmart_ship_order", ship, own)):
            with self.assertRaises(pt.ToolError, msg=(tool, args)):
                self.walmart(tool, args, True, order)
        returns = {"returnOrders": [{"returnOrderId": "R1", "customerOrderId": "C1", "returnOrderLines": [{"returnOrderLineNumber": 1, "quantity": {"measurementValue": 2}, "refundedQty": 1}]}]}
        self.assertEqual(self.walmart("walmart_refund_return", {"returnOrderId": "R1"}, True, returns),
                         [{"customerOrderId": "C1", "refundLines": [{"returnOrderLineNumber": 1, "quantity": {"unitOfMeasure": "EA", "measurementValue": 1}}]}])

    def test_changes_need_the_switch_and_a_yes_each_time(self):
        for cls, count in ((pt.RFMS, 9), (pt.Walmart, 5), (pt.Motive, 1)):
            off, on = ([t["name"] for t in cls({}, {"allow": allow}).tool_list()] for allow in (False, True))
            self.assertEqual(len(on) - len(off), count, cls.id)
            for t in cls.tools:
                if t["method"] != "GET":
                    self.assertTrue(t["switch"] and t["ask"] and t["money"], t["name"])

    def test_motive_messages_stop_at_the_first_one_in_doubt(self):
        a = pt.Motive({"api_key": "motive-key-1"}, {"allow": True}, True)
        fake = FakeHTTP((200, {}, {"success": True}), (502, {}, {}), (200, {}, {"success": True}))
        with mock.patch.object(pt, "http", fake):
            out = json.loads(a.call("motive_send_message", {"driver_ids": [7, "8", 9, 7], "body": "Call in"}))
        self.assertEqual((out["sent"], out["failed"]["driver_id"], out["not_sent"], len(fake.calls)), ([7], 8, [9], 2))
        self.assertIn("may or may not", out["failed"]["why"])
        self.assertEqual(fake.calls[0]["url"], "https://api.gomotive.com/v1/messages?recipient_id=7&body=Call+in")

    def rfms(self, tool, args, *answers):
        a = pt.RFMS({"store_queue": "store-q", "api_key": "rfms-key-1"}, {"allow": True}, True)
        a.session, fake = "sess-123456", FakeHTTP(*answers)
        with mock.patch.object(pt, "http", fake), mock.patch.object(pt.time, "sleep"):
            return a.call(tool, args), fake.calls

    def test_rfms_changes(self):
        _, (call,) = self.rfms("rfms_update_order", {"number": "CG1", "fields": {"poNumber": "12"}}, (200, {}, {"status": "success"}))
        self.assertEqual((call["url"], json.loads(call["body"])), ("https://api.rfms.online/v2/order", {"number": "CG1", "poNumber": "12"}))
        for tool, args, answer in (("rfms_update_order", {"number": "CG1", "fields": {"lines": []}}, {}), ("rfms_add_notes", {"number": "CG1"}, {}),
                                   ("rfms_add_notes", {"number": "CG1", "privateNotes": "x"}, {"status": "failed", "result": "no"}),
                                   ("rfms_add_notes", {"number": "CG1", "privateNotes": "x"}, {"status": "waiting", "detail": "m1"}),
                                   ("rfms_set_job_notes", {"id": 4, "workOrderNotes": "new"}, {"workOrderNotes": "old"}),
                                   ("rfms_record_payment", {"documentNumber": "1", "paymentMethod": "cash", "paymentAmount": -4, "receiptAccountId": 1}, {})):
            with self.assertRaises(pt.ToolError, msg=(tool, answer)):
                self.rfms(tool, args, (200, {}, answer))
        # A read waits for the store's own server.
        text, calls = self.rfms("rfms_list_crews", {}, (200, {}, {"status": "waiting", "detail": "m1"}), (200, {}, {"status": "success", "result": ["A"]}))
        self.assertIn("A", text)
        self.assertEqual(calls[1]["headers"]["messageId"], "m1")

    def test_a_change_without_an_answer_is_in_doubt(self):
        def gone(*_a, **_k):
            raise pt.NoAnswer("Could not reach the service.")
        with mock.patch.object(pt, "http", gone):
            for cls, creds, tool, args, doubt in ((pt.Notion, {"token": "t" * 9}, "notion_get_page", {"page_id": "p"}, False),
                                                  (pt.RFMS, {"store_queue": "q", "api_key": "k" * 9}, "rfms_export_quote", {"number": "1"}, False),
                                                  (pt.Motive, {"api_key": "k" * 9}, "motive_send_message", {"driver_ids": [1], "body": "x"}, True)):
                a = cls(creds, {"allow": True}, True)
                out = pt.answer("call", cls.id, {"creds": creds, "options": {"allow": True}, "approved": True, "tool": tool, "args": args})
                self.assertEqual("may or may not" in json.dumps(out), doubt, a.id)

    def test_toast_reads_the_location_that_was_asked_for(self):
        one, two = "6f1c2b3a-1d2e-4f5a-9b8c-7d6e5f4a3b2c", "7f1c2b3a-1d2e-4f5a-9b8c-7d6e5f4a3b2c"
        a = pt.Toast({"client_id": "cid", "client_secret": "secret-1", "restaurant_guid": one + "\n" + two, "api_url": "https://ws-sandbox-api.toasttab.com"})
        a.token, fake = "tok-123456", FakeHTTP((200, {}, []))
        self.assertIn("location", a.tool_list()[0]["inputSchema"]["required"])
        with mock.patch.object(pt, "http", fake):
            a.call("toast_jobs", {"location": two})
            for bad in ({}, {"location": "x"}):
                with self.assertRaises(pt.ToolError):
                    a.call("toast_jobs", bad)
        (call,) = fake.calls
        self.assertEqual((call["url"], call["headers"]["Toast-Restaurant-External-ID"]), ("https://ws-sandbox-api.toasttab.com/labor/v1/jobs", two))

    def test_n8n_update_keeps_what_was_not_passed(self):
        calls = self.call(pt.N8N, {"url": "https://n8n.example.com", "api_key": "n8n-key-1"}, "n8n_update_workflow", {"id": "7", "name": "New"},
                          (200, {}, {"name": "Old", "nodes": [1], "connections": {"a": 1}, "settings": {}, "id": "7"}), (200, {}, {}))
        self.assertEqual(calls[1]["method"], "PUT")
        self.assertEqual(json.loads(calls[1]["body"]), {"name": "New", "nodes": [1], "connections": {"a": 1}, "settings": {"executionOrder": "v1"}})

    def test_meta_ads_never_turns_an_ad_on(self):
        creds = {"token": "meta-token-1"}
        (call,) = self.call(pt.MetaAds, creds, "meta_ads_create_ad", {"account": "act_1", "name": "n", "adset_id": "1", "creative": {}, "params": {"status": "ACTIVE"}})
        self.assertEqual(json.loads(call["body"])["status"], "PAUSED")
        with self.assertRaises(pt.ToolError):
            self.call(pt.MetaAds, creds, "meta_ads_update", {"id": "123", "params": {"status": "ACTIVE"}})
        with self.assertRaises(pt.ToolError):
            self.call(pt.MetaAds, creds, "meta_ads_update", {"id": "123", "name": "x"}, (200, {}, {"status": "ACTIVE"}))
        raw = lambda *answers, **args: self.call(pt.MetaAds, creds, "meta_ads_api_request", args, *answers)  # noqa: E731
        for args in ({"method": "POST", "path": "/123", "params": {"status": "ACTIVE"}}, {"method": "POST", "path": "/123", "params": {"method": "delete"}}, {"path": "/123", "params": {"Method": "delete"}},
                     {"method": "DELETE", "path": "/123"}, {"method": "POST", "path": "/", "body": {"batch": [{"relative_url": "123?status=ACTIVE"}]}}, {"method": "POST", "path": "/act_1/asyncbatchrequests"},
                     {"method": "POST", "path": "/act_1/ads", "body": {"adset_spec": '{"status": "ACTIVE"}'}}, {"method": "POST", "path": "/123", "body": {"configured_status": "active"}}):
            with self.assertRaises(pt.ToolError, msg=args):
                raw((200, {}, {"status": "PAUSED"}), **args)
        with self.assertRaises(pt.ToolError):
            self.call(pt.MetaAds, creds, "meta_ads_get", {"id": "123", "params": {"method": "delete"}})
        (call,) = raw(method="POST", path="/123/Copies/", body={"status_option": "ACTIVE", "deep_copy": True})
        self.assertEqual(json.loads(call["body"]), {"status_option": "PAUSED", "deep_copy": False})
        for path in ("/me/feed", "/act_1", "/123"):  # /123 has no status here, so it is no ad
            with self.assertRaises(pt.NeedsOK, msg=path):
                self.call(pt.MetaAds, creds, "meta_ads_api_request", {"method": "POST", "path": path, "body": {}}, approved=False)

    def test_read_only_accounts_stay_read_only(self):
        with self.assertRaises(pt.ToolError):
            self.call(pt.Microsoft365, {"access_token": "a" * 9, "read_only": "yes"}, "m365_api_request", {"method": "POST", "path": "/me/messages", "body": {}})
        self.assertNotIn("m365_send_mail", [t["name"] for t in pt.Microsoft365({"read_only": "yes"}).tool_list()])
        with self.assertRaises(pt.ToolError):
            self.call(pt.Shopify, {"store_domain": "s.myshopify.com", "access_token": "a" * 9}, "shopify_graphql", {"query": "mutation { productCreate { id } }"})
        self.call(pt.Shopify, {"store_domain": "s.myshopify.com", "access_token": "a" * 9}, "shopify_graphql", {"query": "{ shop { name } } # no mutation"})

    def test_sprout_posts_are_drafts(self):
        (call,) = self.call(pt.SproutSocial, {"api_key": "sprout-key", "customer_id": "42"}, "sprout_social_draft_post", {"group_id": 1, "customer_profile_ids": [2], "text": "hi", "params": {"is_draft": False}})
        self.assertEqual(call["url"], "https://api.sproutsocial.com/v1/42/publishing/posts")
        self.assertIs(json.loads(call["body"])["is_draft"], True)

    def test_netlify_uploads_only_what_is_new(self):
        sha = hashlib.sha1(b"hi").hexdigest()
        calls = self.call(pt.Netlify, {"api_key": "nfp_123456"}, "netlify_deploy", {"site_id": "s", "files": {"index.html": "hi", "/a.css": "b"}},
                          (200, {}, {"id": "d1", "required": [sha]}), (200, {}, {}))
        self.assertEqual([c["method"] for c in calls], ["POST", "PUT"])
        self.assertEqual(calls[1]["url"], "https://api.netlify.com/api/v1/deploys/d1/files/index.html")
        self.assertEqual(calls[1]["body"], b"hi")


class Script(unittest.TestCase):
    def run_script(self, args, req):
        return subprocess.run([sys.executable, "-I", str(SCRIPT), *args], input=json.dumps(req), capture_output=True, text=True, env={}, timeout=20)

    def test_tools_and_calls_answer_json(self):
        out = json.loads(self.run_script(["tools", "thrivecart"], {}).stdout)
        self.assertIn("thrivecart_list_products", [t["name"] for t in out["tools"]])
        out = json.loads(self.run_script(["call", "thrivecart"], {"tool": "thrivecart_ping"}).stdout)
        self.assertFalse(out["ok"])  # no key, never a crash
        self.assertIn("Credentials are missing", out["message"])
        out = json.loads(self.run_script(["call", "letsbook"], {"tool": "letsbook_cancel_booking", "args": {"id": "1", "reason": "x"}}).stdout)
        self.assertEqual(out, {"ok": False, "ask": "Cancel this booking in Let's Book?", "money": False, "scope": "", "cost": None})

    def test_check_reports_json(self):
        self.assertEqual(json.loads(self.run_script(["check", "letsbook"], {}).stdout)["ok"], False)

    def test_unknown_app(self):
        self.assertEqual(self.run_script(["call", "nope"], {}).returncode, 2)


if __name__ == "__main__":
    unittest.main()
