// Runs in a page the agent wrote, before any of the page's own code. It takes
// away the ways out that the page's policy does not cover: WebRTC, <link>
// (Chrome fetches rel=prerender whatever the policy says), a frame, and a
// link pressed with ⌘ or Shift, which opens a tab the sandbox does not stop.
// A link asks the owner instead. A form runs the page's own code and is never
// sent: with a key held Chrome would send it from a new tab, whatever the
// policy says.
//
// Chrome connects to the server of a frame's address before it asks whether
// the policy allows the frame, and a host's name can carry text. So no frame
// may ever be made, not even one that is taken out at once, and this one may
// not go anywhere (see the navigate event below).
//
// The page can replace any function it can reach, so everything used after
// its code starts is kept here first and called through `apply`.
(function () { try {
  var apply = Reflect.apply, w = window, D = Document.prototype, E = Element.prototype, S = ShadowRoot.prototype
  function getter(o, k) { return Object.getOwnPropertyDescriptor(o, k).get }
  function fix(o, k, v) { try { Object.defineProperty(o, k, { value: v, writable: false, configurable: false }) } catch (e) { /* Not in this browser. */ } }

  ;['RTCPeerConnection', 'webkitRTCPeerConnection', 'mozRTCPeerConnection', 'XSLTProcessor', 'MediaMetadata'].forEach(function (k) { fix(w, k, undefined) })
  // Other ways to turn text into elements, those of later browsers included.
  ;[E, S, D, Document, DocumentFragment.prototype, CharacterData.prototype, Range.prototype].forEach(function (o) {
    Object.getOwnPropertyNames(o).forEach(function (k) { if (/HTML/.test(k) && !/^(inner|outer|insertAdjacent|get)HTML$/.test(k)) fix(o, k, undefined) })
  })
  fix(D, 'open', undefined)

  // Chrome tells a page that has an address of its own before it leaves, and
  // lets it say no. Page.tsx gives it one there. Without the event this throws,
  // and the page doesn't run. Other browsers ask the policy first.
  var prevent = Event.prototype.preventDefault
  if (location.protocol !== 'about:') {
    var going = getter(NavigateEvent.prototype, 'destination'), stays = getter(NavigationDestination.prototype, 'sameDocument')
    var saves = getter(NavigateEvent.prototype, 'downloadRequest'), where = getter(NavigationDestination.prototype, 'url')
    navigation.addEventListener('navigate', function (event) {
      var to = apply(going, event, [])
      if (!apply(stays, to, []) && (apply(saves, event, []) === null || !apply(test, file, [apply(where, to, [])]))) apply(prevent, event, [])
    })
  }

  // Elements that never belong here, removed wherever they turn up.
  var banned = 'link,iframe,frame,fencedframe,object,embed'
  var all = E.querySelectorAll, inPart = DocumentFragment.prototype.querySelectorAll, inPage = D.querySelectorAll
  var matches = E.matches, remove = E.remove, kind = getter(Node.prototype, 'nodeType'), content = getter(HTMLTemplateElement.prototype, 'content')
  function sweep(node) {
    var type = apply(kind, node, []), find = type === 1 ? all : type === 11 ? inPart : type === 9 ? inPage : null, found, i
    if (type === 1 && apply(matches, node, [banned])) return apply(remove, node, [])
    if (!find) return
    found = apply(find, node, [banned])
    for (i = 0; i < found.length; i++) apply(remove, found[i], [])
    found = apply(find, node, ['template'])
    for (i = 0; i < found.length; i++) try { sweep(apply(content, found[i], [])) } catch (e) { /* Another kind of template. */ }
  }
  var observe = MutationObserver.prototype.observe, seen = new MutationObserver(function (list) {
    for (var i = 0; i < list.length; i++) for (var j = 0, added = list[i].addedNodes; j < added.length; j++) sweep(added[j])
  })
  function watch(node) { apply(observe, seen, [node, { childList: true, subtree: true }]) }
  watch(document)

  // A <link> or a frame starts loading the moment it is in the page, so none
  // may be made: not from text, which all passes the default policy, nor by a
  // call. The policy also stops location = 'javascript:…', which could put
  // another page here, without this lock.
  var swap = RegExp.prototype[Symbol.replace], link = /<(?:[^\s<>/"'=:]*:)?(?:link|iframe|frameset|fencedframe)(?=[\t\n\f\r />])/gi
  var never = { link: 1, iframe: 1, frame: 1, frameset: 1, fencedframe: 1, object: 1, embed: 1 }, test = RegExp.prototype.test, address = /^Location/
  fix(link, 'exec', RegExp.prototype.exec)
  fix(link, 'flags', 'gi')
  fix(address, 'exec', RegExp.prototype.exec)
  Object.setPrototypeOf(never, null)
  function same(text, type, sink) { return apply(test, address, [sink]) ? null : text }
  if (w.trustedTypes) trustedTypes.createPolicy('default', { createHTML: function (text) { return apply(swap, link, [text, '<meta']) }, createScript: same, createScriptURL: same })
  var name = getter(E, 'localName'), create = D.createElement, createIn = D.createElementNS, createPage = DOMImplementation.prototype.createDocument
  function made(node) { return never[apply(name, node, [])] ? apply(create, document, ['meta']) : node }
  fix(D, 'createElement', function (tag) { return made(apply(create, this, [tag])) })
  fix(D, 'createElementNS', function (space, tag) { return made(apply(createIn, this, [space, tag])) })
  fix(DOMImplementation.prototype, 'createDocument', function (space, tag, type) { var page = apply(createPage, this, [space, tag, type || null]); sweep(page); return page })
  var parse = DOMParser.prototype.parseFromString
  fix(DOMParser.prototype, 'parseFromString', function (text, type) { var page = apply(parse, this, [text, type]); sweep(page); return page })
  var define = CustomElementRegistry.prototype.define
  fix(CustomElementRegistry.prototype, 'define', function (tag, type) { apply(define, this, [tag, type]) })
  function write() { var s = document.currentScript, text = [].join.call(arguments, ''); s ? s.insertAdjacentHTML('beforebegin', text) : document.body.insertAdjacentHTML('beforeend', text) }
  fix(D, 'write', write)
  fix(D, 'writeln', write)

  // Hears a form's submit event before the page does, and keeps the browser
  // from doing anything about it. What is left is to close a dialog.
  var listen = EventTarget.prototype.addEventListener, closest = E.closest, shut = HTMLDialogElement.prototype.close, dialog = /^dialog$/i
  var aim = getter(Event.prototype, 'target'), by = getter(SubmitEvent.prototype, 'submitter'), later = w.setTimeout
  fix(dialog, 'exec', RegExp.prototype.exec)
  function submit(event) {
    apply(prevent, event, [])
    var form = apply(aim, event, []), button = apply(by, event, []), stay = false, box
    if (!apply(test, dialog, [button && apply(attribute, button, ['formmethod']) || apply(attribute, form, ['method']) || ''])) return
    box = apply(closest, form, ['dialog'])
    fix(event, 'preventDefault', function () { stay = true })
    apply(later, w, [function () { if (box && !stay) apply(shut, box, button ? [apply(attribute, button, ['value']) || ''] : []) }, 0])
  }
  addEventListener('submit', submit, true)
  fix(HTMLFormElement.prototype, 'submit', function () {})

  // The first listener on the window hears a press before the page can, and
  // no part of the page is closed to it.
  var shadow = E.attachShadow
  fix(E, 'attachShadow', function (options) { var root = apply(shadow, this, [{ mode: 'open', delegatesFocus: !!(options && options.delegatesFocus), slotAssignment: options && options.slotAssignment || 'named' }]); watch(root); apply(listen, root, ['submit', submit, true]); return root })
  var M = MouseEvent.prototype, K = KeyboardEvent.prototype, keys = ['ctrlKey', 'altKey', 'shiftKey', 'metaKey']
  var mouse = keys.concat('button').map(function (k) { return getter(M, k) }), board = keys.map(function (k) { return getter(K, k) })
  function held(event, from) { for (var i = 0; i < from.length; i++) if (apply(from[i], event, [])) return true; return false }
  function modified(event) { try { return held(event, mouse) } catch (e) { return false } }

  var path = Event.prototype.composedPath, attribute = E.getAttribute, attributeIn = E.getAttributeNS, rootOf = Node.prototype.getRootNode, one = E.querySelector
  var up = w.parent, web = /^https?:/i, file = /^(data|blob):/i
  fix(web, 'exec', RegExp.prototype.exec)
  fix(file, 'exec', RegExp.prototype.exec)
  function say(message) { up.postMessage(message, '*') }
  function target(link) { return apply(attribute, link, ['href']) || apply(attributeIn, link, ['http://www.w3.org/1999/xlink', 'href']) || '' }
  function ask(url) { if (!apply(test, web, [url])) return false; say({ type: 'azaris-page:link', url: url }); return true }
  function isLink(node) { try { return apply(matches, node, ['a,area,math,math *']) } catch (e) { return false /* The document or the window. */ } }
  function isUse(node) { try { return apply(matches, node, ['use']) } catch (e) { return false } }
  function drawn(use) {
    var id = target(use), root = apply(rootOf, use, []), i, found
    if (id[0] !== '#') return null
    found = apply(root === document ? inPage : inPart, root, ['[id]'])
    for (i = 0; i < found.length; i++) if ('#' + apply(attribute, found[i], ['id']) === id) return isLink(found[i]) ? found[i] : apply(one, found[i], ['a'])
    return null
  }
  function press(event) {
    var nodes = apply(path, event, []), at = null, href, i
    for (i = 0; i < nodes.length && !at; i++) if (isLink(nodes[i])) at = nodes[i]
    if (!at) for (i = 0; i < nodes.length && !at; i++) if (isUse(nodes[i])) {
      // SVG's <use> keeps the link it draws to itself, so this is a guess from
      // what it names. With a key held nothing may open on a guess.
      at = drawn(nodes[i])
      if (modified(event)) apply(prevent, event, [])
    }
    if (!at) return
    href = target(at)
    // An ordinary press can only move this frame, which the app's policy stops.
    if (!modified(event) && (!href || href[0] === '#' || at.download && apply(test, file, [href]))) {
      // Safari would load the page again to go to a part of it, and lose what is in it.
      if (href[0] !== '#' || !/^Apple/.test(navigator.vendor)) return
      apply(prevent, event, [])
      var part = document.getElementById(decodeURIComponent(href.slice(1)))
      if (part) part.scrollIntoView()
      return
    }
    apply(prevent, event, [])
    ask(href)
  }
  addEventListener('click', press, true)
  addEventListener('auxclick', press, true)
  var click = HTMLElement.prototype.click
  fix(HTMLElement.prototype, 'click', function () { if (!isLink(this) || !ask(target(this))) apply(click, this, []) })
  fix(w, 'open', function (url) { ask('' + url); return null })

  // A press the page makes up reaches no listener when its link is not in the
  // page, and can't always be prevented. It asks too, and never has a key held.
  var send = EventTarget.prototype.dispatchEvent, typeOf = getter(Event.prototype, 'type'), bubbles = getter(Event.prototype, 'bubbles'), cancelable = getter(Event.prototype, 'cancelable')
  var x = getter(M, 'clientX'), y = getter(M, 'clientY'), startMouse = M.initMouseEvent
  function keyed(event) { try { return held(event, board) } catch (e) { return false } }
  fix(EventTarget.prototype, 'dispatchEvent', function (event) {
    var type = ''
    try { type = apply(typeOf, event, []) } catch (e) { /* Not an event: the browser says so. */ }
    if (type === 'click' || type === 'auxclick') {
      if (keyed(event) || isLink(this) && ask(target(this))) return true
      if (modified(event)) apply(startMouse, event, [type, apply(bubbles, event, []), apply(cancelable, event, []), w, 1, 0, 0, apply(x, event, []), apply(y, event, []), false, false, false, false, 0, null])
    }
    return apply(send, this, [event])
  })

  // Tells the chat that the page is there and how tall it is.
  var last = -1
  function size() {
    var root = document.documentElement, height = Math.ceil(root.scrollHeight > root.clientHeight ? root.scrollHeight : root.getBoundingClientRect().height)
    if (height !== last) { last = height; say({ type: 'azaris-page:height', height: height }) }
  }
  var watched = new ResizeObserver(size)
  watched.observe(document.documentElement)
  document.addEventListener('DOMContentLoaded', function () { watched.observe(document.body); size() })
  addEventListener('load', function () { size(); say({ type: 'azaris-page:here' }) })
} catch (e) { window.stop() /* Without the lock the page must not run. */ } })()
