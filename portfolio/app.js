(function () {
  var D = window.PORTFOLIO, P = D.projects;
  function $(s) { return document.querySelector(s); }
  function esc(s) {
    return String(s).replace(/[&<>"]/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c];
    });
  }
  function n(v) { return v == null ? "-" : v.toLocaleString("en-US"); }
  function sum(k) { return P.reduce(function (a, p) { return a + (p.stats[k] || 0); }, 0); }
  function li(a) { return a.map(function (t) { return "<li>" + esc(t) + "</li>"; }).join(""); }

  $("#repoLink").href = D.daagentRepo;
  $("#gen").textContent = "Figures measured " + D.generated + ".";

  var done = P.filter(function (p) { return p.status === "shipped"; }).length;
  $("#totals").innerHTML = [
    ["Projects started", P.length],
    ["Complete or nearly", done],
    ["Tests passing", sum("tests")],
    ["Commits", sum("commits")],
    ["Lines of source", sum("srcLoc")]
  ].map(function (r) {
    return "<div><dt>" + r[0] + "</dt><dd>" + n(r[1]) + "</dd></div>";
  }).join("");

  function card(p) {
    var pips = "";
    for (var i = 1; i <= 5; i++) pips += '<i class="' + (i <= p.usefulness ? "on" : "") + '"></i>';
    return '<article class="proj" id="' + p.slug + '">' +
      '<div class="rail">' +
        '<div><span class="chip ' + p.status + '">' + esc(p.statusLabel) + '</span></div>' +
        '<div><div class="cat">' + esc(p.category) + '</div><h3>' + esc(p.name) + '</h3></div>' +
        '<p class="tag">' + esc(p.tagline) + '</p>' +
        '<dl class="meters">' +
          '<div><dt>Tests</dt><dd>' + n(p.stats.tests) + '</dd></div>' +
          '<div><dt>Commits</dt><dd>' + n(p.stats.commits) + '</dd></div>' +
          '<div><dt>Source LOC</dt><dd>' + n(p.stats.srcLoc) + '</dd></div>' +
          '<div><dt>Test LOC</dt><dd>' + n(p.stats.testLoc) + '</dd></div>' +
        '</dl>' +
        '<div class="use" role="img" aria-label="Usefulness ' + p.usefulness + ' out of 5"><span>Usefulness ' + p.usefulness + '/5</span><div class="pips">' + pips + '</div></div>' +
        '<ul class="tags">' + p.stack.map(function (s) { return "<li>" + esc(s) + "</li>"; }).join("") + '</ul>' +
        '<a class="btn" href="' + esc(p.links.repo) + '" rel="noopener">View on GitHub</a>' +
      '</div>' +
      '<div class="main">' +
        '<div><p class="lbl">What it is</p><p>' + esc(p.what) + '</p></div>' +
        '<div><p class="lbl">Who it is for</p><p>' + esc(p.who) + '</p></div>' +
        '<div class="two">' +
          '<div class="pc pro"><h4>Pros</h4><ul>' + li(p.pros) + '</ul></div>' +
          '<div class="pc con"><h4>Cons</h4><ul>' + li(p.cons) + '</ul></div>' +
        '</div>' +
        '<div><p class="lbl">Checked locally</p><ul class="ver">' + li(p.verified) + '</ul></div>' +
        '<div class="verdict"><p class="lbl">Is it useful</p><p>' + esc(p.verdict) + '</p></div>' +
        '<div><p class="lbl">Try it</p><pre>' + esc(p.try.join("\n")) + '</pre></div>' +
      '</div></article>';
  }

  function render(f) {
    var rows = P.filter(function (p) { return f === "all" || p.status === f; });
    $("#list").innerHTML = rows.length ? rows.map(card).join("") : '<div class="empty">No projects with this status yet.</div>';
  }
  render("all");
  document.querySelectorAll(".filters button").forEach(function (b) {
    b.addEventListener("click", function () {
      document.querySelectorAll(".filters button").forEach(function (x) {
        x.setAttribute("aria-pressed", String(x === b));
      });
      render(b.dataset.f);
    });
  });

  $("#cmp").innerHTML = "<thead><tr><th>Project</th><th>Status</th><th>Tests</th><th>Commits</th><th>Usefulness</th><th>Biggest gap</th></tr></thead><tbody>" +
    P.map(function (p) {
      return "<tr><td><a href=\"#" + p.slug + "\">" + esc(p.name) + "</a></td><td>" + esc(p.statusLabel) +
        "</td><td class=\"num\">" + n(p.stats.tests) + "</td><td class=\"num\">" + n(p.stats.commits) +
        "</td><td class=\"num\">" + p.usefulness + "/5</td><td>" + esc(p.cons[0]) + "</td></tr>";
    }).join("") + "</tbody>";

  var KEY = "daagent-ledger-theme";
  try { var s = localStorage.getItem(KEY); if (s) document.documentElement.setAttribute("data-theme", s); } catch (e) {}
  $("#themeBtn").addEventListener("click", function () {
    var cur = document.documentElement.getAttribute("data-theme");
    var dark = cur ? cur === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    var next = dark ? "light" : "dark";
    document.documentElement.setAttribute("data-theme", next);
    try { localStorage.setItem(KEY, next); } catch (e) {}
  });
})();
