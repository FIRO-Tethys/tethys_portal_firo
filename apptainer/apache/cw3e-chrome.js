/* cw3e-chrome.js -- puts the live CW3E site header and footer on a portal page.
 *
 * In development the dev proxy injects this script into every portal page
 * (cw3e-chrome.conf), imitating the CW3E VM, which adds its own header and
 * footer. It
 * fetches a page of the CW3E WordPress site, takes its header and footer and the
 * stylesheets they need, and mounts each in a shadow DOM at the top and bottom
 * of <body>. The shadow DOM keeps the site's global CSS (body, a, button, h1...)
 * off the portal and dashboard, and the portal's off the header. Whatever CW3E
 * changes in WordPress shows up here on the next load; nothing is copied.
 *
 * It does what the site's own scripts do for the header (WordPress's navigation
 * module and the theme's jQuery screen.js), since neither runs in a shadow DOM:
 * the mobile menu, the submenus and the search toggle.
 *
 * Options, as attributes on the <script> tag:
 *   data-source  URL of the CW3E page to borrow from (default "/", the site's
 *                home page on the same host)
 *   data-base    URL the page's own relative links resolve against (default
 *                data-source). Set it when data-source is a proxy, as in dev.
 *   data-ttl     seconds to reuse a fetched page within a browser tab (default 600)
 */
(function () {
  "use strict";

  var options = document.currentScript ? document.currentScript.dataset : {};
  var source = new URL(options.source || "/", location.href);
  var base = new URL(options.base || source.href, location.href);
  var ttl = Number(options.ttl || 600) * 1000;
  var CACHE_KEY = "cw3e-chrome:" + source.href;

  // Classes on the site's <body> that describe one page, not the site. The rest
  // (wp-theme-cw3e, wp-custom-logo...) are kept so the site's body.<class> rules
  // still match.
  var PAGE_CLASS = /^(home|page|page-id-\d+|page-template.*|wp-singular|single.*|postid-\d+|blog|archive|search.*|logged-in|admin-bar)$/;

  /* ---------------------------------------------------------- fetching */

  function fetchText(url) {
    return fetch(url, { credentials: "omit" }).then(function (res) {
      if (!res.ok) throw new Error(res.status + " " + url);
      return res.text();
    });
  }

  function fetchPage() {
    try {
      var cached = JSON.parse(sessionStorage.getItem(CACHE_KEY) || "null");
      if (cached && Date.now() - cached.at < ttl) return Promise.resolve(cached.html);
    } catch (e) {
      /* no storage: fetch every time */
    }
    return fetchText(source.href).then(function (html) {
      try {
        sessionStorage.setItem(CACHE_KEY, JSON.stringify({ at: Date.now(), html: html }));
      } catch (e) {
        /* full or blocked: fine */
      }
      return html;
    });
  }

  // The site names its own files by their public URL (base). In dev, base is a
  // different origin than source, so they are fetched through source instead.
  function fetchable(url) {
    return url.indexOf(base.href) === 0
      ? source.href + url.slice(base.href.length)
      : url;
  }

  /* -------------------------------------------------------------- urls */

  function absolute(value, from) {
    var v = (value || "").trim();
    if (!v || /^(data:|mailto:|tel:|#|javascript:)/i.test(v)) return value;
    try {
      return new URL(v, from).href;
    } catch (e) {
      return value;
    }
  }

  function absolutizeCssUrls(text, from) {
    return text.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/g, function (m, q, raw) {
      return /^(data:|#)/.test(raw.trim()) ? m : 'url("' + absolute(raw, from) + '")';
    });
  }

  function absolutizeMarkup(root) {
    root.querySelectorAll("[href],[src],[action],[srcset],[style]").forEach(function (el) {
      ["href", "src", "action"].forEach(function (attr) {
        if (el.hasAttribute(attr)) el.setAttribute(attr, absolute(el.getAttribute(attr), base));
      });
      if (el.hasAttribute("srcset")) {
        el.setAttribute(
          "srcset",
          el
            .getAttribute("srcset")
            .split(",")
            .map(function (part) {
              var bits = part.trim().split(/\s+/);
              bits[0] = absolute(bits[0], base);
              return bits.join(" ");
            })
            .join(", "),
        );
      }
      if (el.hasAttribute("style")) {
        el.setAttribute("style", absolutizeCssUrls(el.getAttribute("style"), base));
      }
    });
  }

  /* --------------------------------------------------------------- css */

  // The site's rules target html, :root and body, which do not exist inside a
  // shadow root. They are pointed at the shadow host and at the wrapper that
  // stands in for <body>.
  function rewriteSelector(selector) {
    return selector
      .split(/,(?![^(]*\))/)
      .map(function (s) {
        var out = s.trim();
        out = out.replace(/^(?:html|:root)((?:[.#[:][^\s>+~]*)?)/, function (m, rest) {
          return rest ? ":host(" + rest + ")" : ":host";
        });
        out = out.replace(/(^|[\s>+~(])body(?=[.#[:\s>+~),]|$)/g, "$1.cw3e-body");
        return out;
      })
      .join(", ");
  }

  function rewriteRules(rules) {
    for (var i = 0; i < rules.length; i++) {
      var rule = rules[i];
      if (rule.type === CSSRule.STYLE_RULE) {
        rule.selectorText = rewriteSelector(rule.selectorText);
      } else if (rule.cssRules) {
        rewriteRules(rule.cssRules);
      }
    }
  }

  var IMPORT = /@import\s+(?:url\()?\s*['"]?([^'")\s;]+)['"]?\s*\)?[^;]*;/g;
  var fontImports = new Set();

  // A constructed stylesheet cannot @import, and @font-face does not apply
  // inside a shadow root, so imported sheets (the site's web fonts) go on the
  // page itself, where they only declare fonts.
  function toSheet(text, from) {
    text = absolutizeCssUrls(text, from).replace(IMPORT, function (m, url) {
      fontImports.add(absolute(url, from));
      return "";
    });
    var sheet = new CSSStyleSheet();
    sheet.replaceSync(text);
    rewriteRules(sheet.cssRules);
    return sheet;
  }

  function loadStyles(doc) {
    var nodes = Array.from(doc.head.querySelectorAll("link[rel='stylesheet'], style"));
    return Promise.all(
      nodes.map(function (node) {
        if (node.tagName === "STYLE") return toSheet(node.textContent, base);
        var href = absolute(node.getAttribute("href"), base);
        return fetchText(fetchable(href))
          .then(function (text) {
            return toSheet(text, href);
          })
          .catch(function (e) {
            console.warn("cw3e-chrome: skipped a stylesheet", e);
            return null;
          });
      }),
    ).then(function (sheets) {
      fontImports.forEach(function (href) {
        if (document.querySelector('link[href="' + href + '"]')) return;
        var link = document.createElement("link");
        link.rel = "stylesheet";
        link.href = href;
        document.head.appendChild(link);
      });
      return sheets.filter(Boolean);
    });
  }

  // Not from the site: the host elements on the portal's pages. The portal's
  // base page centers its children in a column, which would shrink them.
  var HOST_CSS =
    ".cw3e-chrome-host{display:block;width:100%;align-self:stretch;}" +
    ".cw3e-chrome-host--header{position:relative;z-index:1031;}";

  /* ------------------------------------------------------------ markup */

  // What the theme's screen.js does to the header at load: Search becomes a
  // toggle for the search region, and the utility buttons and search region
  // are copied into the mobile menu.
  function prepareHeader(header) {
    var link = header.querySelector(".is-style-search .wp-element-button");
    if (link) {
      var button = document.createElement("button");
      button.type = "button";
      button.id = "navbar--search-toggle";
      button.className = "wp-block-button__link wp-element-button";
      button.setAttribute("aria-expanded", "false");
      button.setAttribute("aria-controls", "navbar--search-region");
      button.textContent = "Search";
      link.replaceWith(button);
    }
    var region = header.querySelector(".navbar--search-region");
    if (region) {
      region.id = "navbar--search-region";
      region.setAttribute("role", "region");
      region.setAttribute("aria-labelledby", "navbar--search-toggle");
      region.hidden = true;
    }
    var mobile = header.querySelector(".wp-block-navigation__responsive-container");
    var buttons = header.querySelector(".utility-nav .wp-block-buttons");
    if (mobile && buttons) {
      var copy = buttons.cloneNode(true);
      copy.id = "mobile-utility-buttons";
      var toggle = copy.querySelector("#navbar--search-toggle");
      if (toggle) {
        toggle.id = "navbar--search-toggle__mobile";
        toggle.setAttribute("aria-controls", "navbar--search-region__mobile");
      }
      mobile.appendChild(copy);
    }
    if (mobile && region) {
      var search = region.cloneNode(true);
      search.id = "navbar--search-region__mobile";
      search.setAttribute("aria-labelledby", "navbar--search-toggle__mobile");
      search.hidden = false;
      var label = search.querySelector(".wp-block-search__label");
      var input = search.querySelector(".wp-block-search__input");
      if (label) label.setAttribute("for", "wp-block-search__input__mobile");
      if (input) input.id = "wp-block-search__input__mobile";
      mobile.appendChild(search);
    }
  }

  function mount(part, bodyClasses, sheets, where) {
    var host = document.createElement("div");
    host.className = "cw3e-chrome-host cw3e-chrome-host--" + where;
    var shadow = host.attachShadow({ mode: "open" });
    shadow.adoptedStyleSheets = sheets;

    var body = document.createElement("div");
    body.className = "cw3e-body " + bodyClasses;
    var blocks = document.createElement("div");
    blocks.className = "wp-site-blocks";
    blocks.appendChild(document.importNode(part, true));
    body.appendChild(blocks);
    shadow.appendChild(body);

    if (where === "header") {
      document.body.insertBefore(host, document.body.firstChild);
    } else {
      document.body.appendChild(host);
    }
    return { host: host, shadow: shadow };
  }

  /* ---------------------------------------------------------- behavior */

  function wire(chrome) {
    var root = chrome.shadow;
    var nav = root.querySelector("nav.wp-block-navigation");
    var modal = nav && nav.querySelector(".wp-block-navigation__responsive-container");
    var search = root.getElementById("navbar--search-region");
    var searchToggle = root.getElementById("navbar--search-toggle");

    function setMenu(open) {
      if (!modal) return;
      modal.classList.toggle("is-menu-open", open);
      modal.classList.toggle("has-modal-open", open);
      chrome.host.classList.toggle("has-modal-open", open);
      document.documentElement.style.overflow = open ? "hidden" : "";
      var opener = nav.querySelector(".wp-block-navigation__responsive-container-open");
      if (opener) opener.setAttribute("aria-expanded", String(open));
      var focus = open
        ? modal.querySelector(".wp-block-navigation__responsive-container-close")
        : opener;
      if (focus) focus.focus();
    }

    function closeSubmenus(except) {
      root
        .querySelectorAll(".wp-block-navigation-submenu__toggle[aria-expanded='true']")
        .forEach(function (t) {
          if (t !== except) t.setAttribute("aria-expanded", "false");
        });
    }

    function setSearch(open) {
      if (!search || !searchToggle) return;
      search.hidden = !open;
      searchToggle.setAttribute("aria-expanded", String(open));
      var input = open && search.querySelector(".wp-block-search__input");
      if (input) input.focus();
    }

    root.addEventListener("click", function (event) {
      var t = event.target;
      if (t.closest(".wp-block-navigation__responsive-container-open")) return setMenu(true);
      if (t.closest(".wp-block-navigation__responsive-container-close")) return setMenu(false);
      var toggle = t.closest(".wp-block-navigation-submenu__toggle");
      if (toggle) {
        var open = toggle.getAttribute("aria-expanded") !== "true";
        closeSubmenus(toggle);
        toggle.setAttribute("aria-expanded", String(open));
        return;
      }
      if (t.closest("#navbar--search-toggle")) return setSearch(!!search && search.hidden);
      if (t.closest("#navbar--search-toggle__mobile")) {
        var input = root.getElementById("wp-block-search__input__mobile");
        if (input) input.focus();
      }
    });

    document.addEventListener("click", function (event) {
      if (event.composedPath().indexOf(chrome.host) !== -1) return;
      closeSubmenus(null);
      if (search && !search.hidden) setSearch(false);
    });

    root.addEventListener("keydown", function (event) {
      if (event.key !== "Escape") return;
      if (modal && modal.classList.contains("is-menu-open")) setMenu(false);
      var expanded = root.querySelector(
        ".wp-block-navigation-submenu__toggle[aria-expanded='true']",
      );
      if (expanded) {
        closeSubmenus(null);
        expanded.focus();
      }
      if (search && !search.hidden) {
        setSearch(false);
        searchToggle.focus();
      }
    });
  }

  /* -------------------------------------------------------------- main */

  function start() {
    if (document.querySelector(".cw3e-chrome-host")) return;
    if (!("adoptedStyleSheets" in Document.prototype)) return;

    fetchPage()
      .then(function (html) {
        var doc = new DOMParser().parseFromString(html, "text/html");
        var header = doc.querySelector("header.wp-block-template-part");
        var footer = doc.querySelector("footer.site-footer");
        if (!header || !footer) throw new Error("no header or footer on " + source.href);

        [header, footer].forEach(function (part) {
          part.querySelectorAll("script, noscript").forEach(function (n) {
            n.remove();
          });
          absolutizeMarkup(part);
        });
        prepareHeader(header);

        var bodyClasses = Array.from(doc.body.classList)
          .filter(function (c) {
            return !PAGE_CLASS.test(c);
          })
          .join(" ");

        return loadStyles(doc).then(function (sheets) {
          var hostSheet = document.createElement("style");
          hostSheet.textContent = HOST_CSS;
          document.head.appendChild(hostSheet);
          wire(mount(header, bodyClasses, sheets, "header"));
          mount(footer, bodyClasses, sheets, "footer");
        });
      })
      .catch(function (e) {
        console.warn("cw3e-chrome: no CW3E header or footer", e);
      });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start);
  } else {
    start();
  }
})();
