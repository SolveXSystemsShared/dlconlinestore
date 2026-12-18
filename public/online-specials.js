(() => {
  const S = window.DLCStore;
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  window.DLCLoadingLines?.rotate(document.querySelector('.li-loading'), 'lounge');
  const list = document.getElementById('onlineSpecials');

  // "Pre-rolls" + "Greenhouse" → "Greenhouse preroll"
  const partLabel = part => {
    const type = part.productType.replace(/^pre-?rolls?$/i, 'preroll').replace(/^buds?\/flower$/i, 'flower').replace(/s$/i, '').toLowerCase();
    return `${part.grade ? `${part.grade} ` : ''}${type}`;
  };

  // One select per unit to choose: "Choose 2" gives two, so two different strains can be picked.
  function partHtml(sp, part) {
    if (part.strainName) return `<li><b>${esc(part.quantity)}×</b> ${esc(part.strainName)} <small>${esc(partLabel(part))}</small></li>`;
    if (!part.options.length) return `<li><b>${esc(part.quantity)}×</b> ${esc(partLabel(part))} <small>none in stock right now</small></li>`;
    const options = part.options.map(o => `<option value="${esc(o.productId)}">${esc(o.name)}</option>`).join('');
    const selects = Array.from({ length: part.quantity }, (_, i) => {
      const id = `pick-${sp.id}-${part.id}-${i}`;
      return `<label class="os-pick" for="${esc(id)}"><span>${part.quantity > 1 ? `${esc(partLabel(part))} ${i + 1}` : `Your ${esc(partLabel(part))}`}</span><select id="${esc(id)}" data-part="${esc(part.id)}" required><option value="">Choose…</option>${options}</select></label>`;
    }).join('');
    return `<li class="os-choose"><b>${esc(part.quantity)}×</b> ${esc(partLabel(part))} <small>you choose</small><div class="os-picks">${selects}</div></li>`;
  }

  function cardFor(sp, products) {
    const amount = sp.credits != null
      ? `<p class="li-card__credits"><strong>${S.price(sp.credits)}</strong></p>`
      : sp.percentOff != null ? `<p class="li-card__credits"><strong>${esc(sp.percentOff)}% off</strong></p>` : '';
    const soldOut = sp.parts.some(part => !part.strainName && !part.options.length);
    const art = S.bundleArt({ ...sp, lines: sp.parts.map(p => ({ productType: p.productType, grade: p.grade, name: p.strainName, quantity: p.quantity })) }, products);
    return `<article class="li-card" id="online-special-${esc(sp.id)}">${art}<div class="li-tags"><span class="li-tag">${sp.kind === 'bundle' ? 'BUNDLE' : 'SPECIAL'}</span><span class="li-tag">ONLINE</span></div>
      <h3>${esc(sp.name)}</h3>${amount}
      ${sp.description ? `<p class="li-card__desc">${esc(sp.description)}</p>` : ''}
      <form class="os-form" data-special="${esc(sp.id)}" novalidate>
        <ul class="li-perks li-perks--items">${sp.parts.map(part => partHtml(sp, part)).join('')}</ul>
        <button class="os-add" type="submit"${soldOut ? ' disabled' : ''}>${soldOut ? 'OUT OF STOCK' : 'ADD TO BAG'}</button>
        <p class="os-status" role="status" aria-live="polite"></p>
      </form></article>`;
  }

  async function add(form) {
    const status = form.querySelector('.os-status');
    const button = form.querySelector('.os-add');
    const selects = [...form.querySelectorAll('select[data-part]')];
    const empty = selects.find(sel => !sel.value);
    if (empty) { status.textContent = 'Choose every item first.'; empty.focus(); return; }
    // Same product chosen twice for one part becomes one pick of two.
    const picks = new Map();
    selects.forEach(sel => {
      const key = `${sel.dataset.part}|${sel.value}`;
      const pick = picks.get(key) || { itemId: sel.dataset.part, productId: sel.value, quantity: 0 };
      pick.quantity++;
      picks.set(key, pick);
    });
    button.disabled = true;
    status.textContent = 'Adding…';
    try {
      await S.addSpecialToCart(form.dataset.special, [...picks.values()]);
      status.innerHTML = 'Added to your bag. <a href="/bag">View bag →</a>';
      selects.forEach(sel => { sel.value = ''; });
    } catch (error) {
      status.textContent = error.message || 'It could not be added just now. Please try again.';
    } finally {
      button.disabled = false;
    }
  }

  Promise.all([S.onlineSpecials(), S.catalog().catch(() => [])]).then(([specials, products]) => {
    list.removeAttribute('aria-busy');
    if (!specials.length) {
      list.innerHTML = '<p class="li-empty">No online specials are running right now. Check back soon.</p>';
      return;
    }
    document.getElementById('onlineLiveText').textContent = `${specials.length} running now`;
    list.innerHTML = specials.map(sp => cardFor(sp, products)).join('');
    list.querySelectorAll('.os-form').forEach(form => form.addEventListener('submit', event => { event.preventDefault(); add(form); }));
    const target = location.hash.startsWith('#online-special-') && document.getElementById(decodeURIComponent(location.hash.slice(1)));
    if (target) { target.classList.add('is-linked'); requestAnimationFrame(() => target.scrollIntoView({ block: 'center' })); }
  }).catch(() => {
    list.removeAttribute('aria-busy');
    list.innerHTML = '<p class="li-error">The online specials could not be loaded just now. <a href="online-specials.html">Try again</a>.</p>';
  });
})();
