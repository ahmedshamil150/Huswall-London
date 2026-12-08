import { adminApi } from '../api.js';
import { escapeHtml, formatDateTime, pageHead, notice, statusLabel, toast, setBusy } from '../ui.js';

/**
 * Supplier control centre.
 *
 * Catalogue/stock sync is connector-specific. Order routing is universal: a
 * paid order is split by supplier and either submitted automatically (when the
 * connector has an order API and auto-submit is on) or queued for a human.
 */

const PRICING_MODES = [
  { value: 'rrp', label: "Supplier's recommended retail price (RRP)" },
  { value: 'markup_percent', label: 'Markup on cost (%)' },
  { value: 'margin_percent', label: 'Target margin (%)' },
  { value: 'fixed_markup', label: 'Fixed markup (pence)' }
];

function pricingModeOptions(selected) {
  return PRICING_MODES.map(
    (mode) =>
      `<option value="${mode.value}"${mode.value === (selected || 'rrp') ? ' selected' : ''}>${escapeHtml(
        mode.label
      )}</option>`
  ).join('');
}

function connectorOptions(connectors, selected) {
  return (connectors.length ? connectors : [{ value: 'manual', label: 'Manual' }])
    .map(
      (connector) =>
        `<option value="${escapeHtml(connector.value)}"${
          connector.value === selected ? ' selected' : ''
        }>${escapeHtml(connector.label)}${connector.orderSubmission ? ' — order API' : ''}</option>`
    )
    .join('');
}

function pricingFields(account = {}) {
  return `
    <div class="field">
      <label>Pricing rule</label>
      <select class="input" name="pricing_mode">${pricingModeOptions(account.pricing_mode)}</select>
      <span class="field__hint">Applied when products are imported or supplier cost changes.</span>
    </div>
    <div class="field">
      <label>Pricing value</label>
      <input class="input" name="pricing_value" type="number" min="0" step="1"
        value="${Number(account.pricing_value ?? 0)}">
      <span class="field__hint">Basis points for % rules (2500 = 25%) or pence for fixed markup. Ignored by the RRP rule.</span>
    </div>
    <div class="field">
      <label>Minimum margin (pence)</label>
      <input class="input" name="min_margin_minor" type="number" min="0" step="1"
        value="${Number(account.min_margin_minor ?? 0)}">
      <span class="field__hint">Floor applied after the rule. 200 = at least £2.00 profit.</span>
    </div>
    <div class="field">
      <label>Round retail price up to (pence)</label>
      <input class="input" name="round_to_minor" type="number" min="0" step="1"
        value="${Number(account.round_to_minor ?? 0)}">
      <span class="field__hint">0 disables rounding. 100 rounds up to whole pounds.</span>
    </div>
    <div class="field">
      <label>Supplier shipping cost (pence)</label>
      <input class="input" name="shipping_cost_minor" type="number" min="0" step="1"
        value="${Number(account.shipping_cost_minor ?? 0)}">
      <span class="field__hint">Recorded for margin reporting; not charged twice to the customer.</span>
    </div>`;
}

function orderStatusBadge(status) {
  const tone =
    status === 'submitted' || status === 'dispatched' || status === 'delivered'
      ? 'green'
      : status === 'failed'
        ? 'red'
        : 'gold';
  return `<span class="badge badge--${tone}">${escapeHtml(statusLabel(status || 'pending'))}</span>`;
}

export async function renderSupplier(view) {
  view.innerHTML = '<div class="empty">Loading supplier configuration…</div>';

  let data;
  try {
    data = await adminApi('/suppliers');
  } catch (error) {
    view.innerHTML = notice(escapeHtml(error.message), 'error');
    return;
  }

  const accounts = data.items ?? [];
  const logs = data.logs ?? [];
  const orders = data.orders ?? [];
  const connectors = data.connectors ?? [];
  const accountById = new Map(accounts.map((account) => [account.id, account]));

  view.innerHTML = `
    ${pageHead({
      title: 'Supplier',
      subtitle: 'Connect suppliers, set your pricing, and route paid orders automatically.',
      actions: `<a class="btn btn--ghost" href="#/orders">Paid orders</a>`
    })}

    <div class="notice">
      <strong>How automatic fulfilment works.</strong>
      <p>Each paid order is split by supplier. If a supplier's connector supports order creation <em>and</em> auto-submit is on, the order is sent immediately. Otherwise it waits in the queue below for you to submit it. Unpaid orders are never sent. AW Dropship has no public order API, so AW orders stay manual.</p>
    </div>

    <div class="notice notice--warn">
      <strong>Pricing is applied on import and supplier cost changes.</strong>
      <p>Retail prices are calculated from supplier cost using the rule below. The sync only re-prices a product while its current price still matches the last price the sync wrote — your manual edits are never overwritten. Images are copied into R2 for products without one.</p>
    </div>

    <section class="card">
      <div class="card__head"><h3>Add a supplier</h3><span class="small muted">Connector + secret name</span></div>
      <div class="card__body">
        <form class="form-grid" id="new-supplier-form">
          <div class="field">
            <label>Name</label>
            <input class="input" name="name" type="text" maxlength="120" required placeholder="My supplier">
          </div>
          <div class="field">
            <label>Connector</label>
            <select class="input" name="connector">${connectorOptions(connectors, 'manual')}</select>
            <span class="field__hint">Only connectors in this codebase can run. Adding a platform requires its API adapter.</span>
          </div>
          <div class="field">
            <label>API base URL</label>
            <input class="input" name="api_base_url" type="url" placeholder="https://api.example.com">
          </div>
          <div class="field">
            <label>Credentials reference</label>
            <input class="input" name="credentials_ref" type="text" pattern="[A-Z0-9_]+"
              placeholder="SUPPLIER_API_TOKEN"
              title="Name of the Worker secret, not the token">
            <span class="field__hint">Worker secret name only. Never paste the token.</span>
          </div>
          <div class="field">
            <label>Order endpoint path</label>
            <input class="input" name="order_path" type="text" placeholder="/orders">
            <span class="field__hint">For custom API connectors. POSTed with the order JSON.</span>
          </div>
          <div class="field">
            <label>Notes</label>
            <input class="input" name="notes" type="text" maxlength="1000">
          </div>
          ${pricingFields({})}
          <div class="field field--full">
            <div class="cluster">
              <button class="btn" type="submit">Add supplier</button>
              <span class="small muted">Saved inactive. Activate it once the secret is in place.</span>
            </div>
          </div>
        </form>
      </div>
    </section>

    ${
      accounts.length
        ? accounts
            .map((account) => {
              const runtime = account.runtime ?? {};
              const counts = account.counts ?? { products: 0, linked: 0 };
              const capabilities = account.capabilities ?? {};
              const submission = capabilities.orderSubmission
                ? account.auto_submit_orders
                  ? 'Automatic'
                  : 'Manual (auto-submit off)'
                : 'Not supported';
              return `<section class="card" data-supplier="${escapeHtml(account.id)}">
                <div class="card__head">
                  <div>
                    <h3>${escapeHtml(account.name || 'Supplier')}</h3>
                    <span class="small muted">${escapeHtml(capabilities.label || account.connector)} · ${
                      account.is_active
                        ? '<span class="badge badge--green">Active</span>'
                        : '<span class="badge badge--grey">Inactive</span>'
                    }</span>
                  </div>
                  <div class="cluster">
                    ${
                      capabilities.productImport
                        ? `<button class="btn btn--ghost btn--sm" type="button" data-test>Test connection</button>`
                        : ''
                    }
                    <button class="btn btn--ghost btn--sm" type="button" data-toggle>${
                      account.is_active ? 'Deactivate' : 'Activate'
                    }</button>
                  </div>
                </div>
                <div class="card__body">
                  <div class="stat-grid" style="margin-bottom:1rem">
                    <div class="stat">
                      <div class="stat__label">Feed products</div>
                      <div class="stat__value">${Number(counts.products || 0)}</div>
                      <div class="stat__meta">${Number(counts.linked || 0)} linked to store products</div>
                    </div>
                    <div class="stat">
                      <div class="stat__label">API token</div>
                      <div class="stat__value" style="font-size:1.1rem">${
                        runtime.token_configured ? 'Configured' : 'Missing'
                      }</div>
                      <div class="stat__meta">${escapeHtml(runtime.credentials_ref || 'No secret name')}</div>
                    </div>
                    <div class="stat">
                      <div class="stat__label">Order submission</div>
                      <div class="stat__value" style="font-size:1.1rem">${escapeHtml(submission)}</div>
                      <div class="stat__meta">${escapeHtml(runtime.order_submission_reason || '')}</div>
                    </div>
                  </div>

                  <form class="form-grid" data-settings-form>
                    <div class="field">
                      <label>Name</label>
                      <input class="input" name="name" type="text" value="${escapeHtml(account.name || '')}">
                    </div>
                    <div class="field">
                      <label>Connector</label>
                      <select class="input" name="connector">${connectorOptions(connectors, account.connector)}</select>
                    </div>
                    <div class="field">
                      <label>API base URL</label>
                      <input class="input" name="api_base_url" type="url"
                        value="${escapeHtml(account.api_base_url || '')}"
                        placeholder="https://api.example.com">
                    </div>
                    <div class="field">
                      <label>Credentials reference</label>
                      <input class="input" name="credentials_ref" type="text"
                        value="${escapeHtml(account.credentials_ref || '')}"
                        placeholder="SUPPLIER_API_TOKEN" pattern="[A-Z0-9_]+"
                        title="Uppercase letters, numbers and underscores only">
                      <span class="field__hint">Worker secret name only — never the token.</span>
                    </div>
                    <div class="field">
                      <label>Order endpoint path</label>
                      <input class="input" name="order_path" type="text"
                        value="${escapeHtml(account.order_path || '')}" placeholder="/orders">
                    </div>
                    <div class="field">
                      <label>Notes</label>
                      <input class="input" name="notes" type="text" value="${escapeHtml(account.notes || '')}">
                    </div>
                    ${pricingFields(account)}
                    <div class="field field--full">
                      <label class="check">
                        <input type="checkbox" name="auto_submit_orders"${
                          account.auto_submit_orders ? ' checked' : ''
                        }${capabilities.orderSubmission ? '' : ' disabled'}>
                        <span>Submit paid orders automatically${
                          capabilities.orderSubmission
                            ? ''
                            : ' (this connector has no order API)'
                        }</span>
                      </label>
                    </div>
                    <div class="field field--full">
                      <div class="cluster">
                        <button class="btn btn--ghost btn--sm" type="submit" data-save>Save details</button>
                        ${
                          capabilities.productImport
                            ? `<label class="check">
                                 <input type="checkbox" data-create-missing>
                                 <span>Create missing store products on sync</span>
                               </label>
                               <button class="btn btn--sm" type="button" data-sync>Sync catalogue &amp; stock</button>`
                            : ''
                        }
                      </div>
                    </div>
                  </form>
                </div>
              </section>`;
            })
            .join('')
        : `<section class="card"><div class="empty">
             No supplier account is configured. Add one above, then apply the database migrations.
           </div></section>`
    }

    <section class="card">
      <div class="card__head"><h3>Supplier order queue</h3><span class="small muted">Most recent 50</span></div>
      ${
        orders.length
          ? `<div class="table-wrap">
               <table class="data-table">
                 <thead><tr><th>Created</th><th>Order</th><th>Supplier</th><th>Status</th><th>Reference / tracking</th><th>Error</th><th>Actions</th></tr></thead>
                 <tbody>
                   ${orders
                     .map((row) => {
                       const supplier = accountById.get(row.supplier_id);
                       const canSubmit =
                         supplier?.capabilities?.orderSubmission &&
                         ['pending', 'awaiting_manual', 'failed'].includes(row.status);
                       return `<tr>
                         <td class="small nowrap">${formatDateTime(row.created_at)}</td>
                         <td class="small"><a class="link" href="#/orders/${escapeHtml(row.order_id)}">${escapeHtml(
                           row.order_number
                         )}</a><br><span class="muted">${escapeHtml(row.email || '')}</span></td>
                         <td class="small">${escapeHtml(supplier?.name || 'Unassigned')}</td>
                         <td>${orderStatusBadge(row.status)}</td>
                         <td class="small">${escapeHtml(row.external_order_id || '—')}${
                           row.tracking_number
                             ? `<br><span class="muted">${escapeHtml(row.carrier || '')} ${escapeHtml(
                                 row.tracking_number
                               )}</span>`
                             : ''
                         }</td>
                         <td class="small muted">${escapeHtml(row.last_error || '—')}</td>
                         <td class="small">
                           <div class="cluster">
                             ${
                               canSubmit
                                 ? `<button class="btn btn--ghost btn--sm" type="button" data-submit-order="${escapeHtml(
                                     row.id
                                   )}">Submit now</button>`
                                 : ''
                             }
                             <button class="btn btn--ghost btn--sm" type="button" data-mark-order="${escapeHtml(
                               row.id
                             )}">Record</button>
                           </div>
                         </td>
                       </tr>`;
                     })
                     .join('')}
                 </tbody>
               </table>
             </div>`
          : '<div class="empty">No supplier orders yet. Paid orders are routed here automatically.</div>'
      }
    </section>

    <section class="card">
      <div class="card__head"><h3>Sync history</h3><span class="small muted">Most recent 20 runs</span></div>
      ${
        logs.length
          ? `<div class="table-wrap">
               <table class="data-table">
                 <thead><tr><th>Started</th><th>Job</th><th>Status</th><th>Processed</th><th>Failed</th><th>Error</th></tr></thead>
                 <tbody>
                   ${logs
                     .map(
                       (log) => `<tr>
                         <td class="small nowrap">${formatDateTime(log.started_at)}</td>
                         <td class="small">${escapeHtml(statusLabel(log.job_type))}</td>
                         <td><span class="badge badge--${
                           log.status === 'success' ? 'green' : log.status === 'failed' ? 'red' : 'gold'
                         }">${escapeHtml(log.status)}</span></td>
                         <td>${Number(log.records_processed ?? 0)}</td>
                         <td>${Number(log.records_failed ?? 0)}</td>
                         <td class="small muted">${escapeHtml(log.error_message || '—')}</td>
                       </tr>`
                     )
                     .join('')}
                 </tbody>
               </table>
             </div>`
          : '<div class="empty">No sync has run yet. Use “Sync catalogue &amp; stock” after configuring the token.</div>'
      }
    </section>`;

  function flash(message, tone = 'success') {
    toast(message, tone);
  }

  function readPricing(form) {
    return {
      pricing_mode: form.elements.pricing_mode.value,
      pricing_value: Number(form.elements.pricing_value.value || 0),
      min_margin_minor: Number(form.elements.min_margin_minor.value || 0),
      round_to_minor: Number(form.elements.round_to_minor.value || 0),
      shipping_cost_minor: Number(form.elements.shipping_cost_minor.value || 0)
    };
  }

  view.querySelector('#new-supplier-form')?.addEventListener('submit', async (event) => {
    event.preventDefault();
    const form = event.currentTarget;
    const button = form.querySelector('button[type="submit"]');
    setBusy(button, true, 'Adding…');
    try {
      await adminApi('/suppliers', {
        method: 'POST',
        body: {
          action: 'create',
          name: form.elements.name.value.trim(),
          connector: form.elements.connector.value,
          api_base_url: form.elements.api_base_url.value.trim(),
          credentials_ref: form.elements.credentials_ref.value.trim(),
          order_path: form.elements.order_path.value.trim(),
          notes: form.elements.notes.value.trim(),
          ...readPricing(form)
        }
      });
      flash('Supplier added. Add its Worker secret, then activate it.');
      await renderSupplier(view);
    } catch (error) {
      flash(error.message, 'error');
      setBusy(button, false);
    }
  });

  view.querySelectorAll('[data-supplier]').forEach((card) => {
    const supplierId = card.dataset.supplier;

    card.querySelector('[data-test]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      setBusy(button, true, 'Testing…');
      try {
        const result = await adminApi('/suppliers', {
          method: 'POST',
          body: { action: 'test', supplier_id: supplierId }
        });
        flash(`Connection succeeded. ${result.products_found} feed products visible.`);
      } catch (error) {
        flash(error.message, 'error');
      } finally {
        setBusy(button, false);
      }
    });

    card.querySelector('[data-toggle]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const activate = button.textContent.trim() === 'Activate';
      setBusy(button, true, 'Saving…');
      try {
        await adminApi('/suppliers', {
          method: 'POST',
          body: { action: 'toggle', supplier_id: supplierId, is_active: activate }
        });
        flash(activate ? 'Supplier activated.' : 'Supplier deactivated.');
        await renderSupplier(view);
      } catch (error) {
        flash(error.message, 'error');
        setBusy(button, false);
      }
    });

    card.querySelector('[data-settings-form]')?.addEventListener('submit', async (event) => {
      event.preventDefault();
      const form = event.currentTarget;
      const button = form.querySelector('[data-save]');
      setBusy(button, true, 'Saving…');
      try {
        await adminApi('/suppliers', {
          method: 'POST',
          body: {
            action: 'update',
            supplier_id: supplierId,
            name: form.elements.name.value.trim(),
            connector: form.elements.connector.value,
            api_base_url: form.elements.api_base_url.value.trim(),
            credentials_ref: form.elements.credentials_ref.value.trim(),
            order_path: form.elements.order_path.value.trim(),
            notes: form.elements.notes.value.trim(),
            auto_submit_orders: form.elements.auto_submit_orders.checked,
            ...readPricing(form)
          }
        });
        flash('Supplier details saved.');
        await renderSupplier(view);
      } catch (error) {
        flash(error.message, 'error');
        setBusy(button, false);
      }
    });

    card.querySelector('[data-sync]')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const createMissing = card.querySelector('[data-create-missing]')?.checked ?? false;
      setBusy(button, true, 'Syncing…');
      try {
        const result = await adminApi('/suppliers', {
          method: 'POST',
          body: {
            action: 'sync',
            supplier_id: supplierId,
            create_missing_products: createMissing
          }
        });
        const summary = result.result ?? {};
        const imagesImported = Number(summary.imagesImported ?? summary.images_imported ?? 0);
        flash(
          `Sync finished. ${Number(summary.productsSeen ?? summary.products_seen ?? 0)} products seen, ${
            Number(summary.productsUpdated ?? summary.products_updated ?? 0)
          } updated${imagesImported ? `, ${imagesImported} image${imagesImported === 1 ? '' : 's'} imported` : ''}.`
        );
        await renderSupplier(view);
      } catch (error) {
        flash(error.message, 'error');
        setBusy(button, false);
      }
    });
  });

  view.querySelectorAll('[data-submit-order]').forEach((button) => {
    button.addEventListener('click', async () => {
      setBusy(button, true, 'Submitting…');
      try {
        const result = await adminApi('/suppliers', {
          method: 'POST',
          body: { action: 'submit_supplier_order', supplier_order_id: button.dataset.submitOrder }
        });
        flash(result.submitted ? 'Order submitted to the supplier.' : 'Order kept in the manual queue.');
        await renderSupplier(view);
      } catch (error) {
        flash(error.message, 'error');
        setBusy(button, false);
      }
    });
  });

  view.querySelectorAll('[data-mark-order]').forEach((button) => {
    button.addEventListener('click', async () => {
      const reference = window.prompt('Supplier order reference (optional):', '') ?? '';
      const tracking = window.prompt('Tracking number (optional):', '') ?? '';
      if (!reference.trim() && !tracking.trim()) return;
      setBusy(button, true, 'Saving…');
      try {
        await adminApi('/suppliers', {
          method: 'POST',
          body: {
            action: 'mark_supplier_submitted',
            supplier_order_id: button.dataset.markOrder,
            external_order_id: reference.trim(),
            tracking_number: tracking.trim()
          }
        });
        flash('Supplier submission recorded.');
        await renderSupplier(view);
      } catch (error) {
        flash(error.message, 'error');
        setBusy(button, false);
      }
    });
  });
}
