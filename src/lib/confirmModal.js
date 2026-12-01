// ============================================================
// Confirmação/aviso no padrão visual do CRM (mesmo "card" dentro de overlay
// já usado no modal de Convidar Usuário, configuracoes.html) -- substitui os
// confirm()/alert()/prompt() nativos do navegador, que fogem do padrão visual
// (pedido do dono, 01/12, depois de ver o popup nativo ao convidar cliente).
// ============================================================

function criarOverlay() {
  const overlay = document.createElement('div');
  overlay.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,0.6);display:flex;align-items:center;justify-content:center;z-index:200;padding:20px;';
  return overlay;
}

// Promise<boolean> -- true se confirmou, false se cancelou/fechou.
export function confirmarAcao({ titulo, corpo, textoConfirmar = 'Confirmar', textoCancelar = 'Cancelar', perigoso = false }) {
  return new Promise((resolve) => {
    const overlay = criarOverlay();
    overlay.innerHTML = `
      <div class="card" style="width:100%;max-width:400px;">
        <div class="mono-label mb-2">${titulo}</div>
        <p style="font-size:13.5px;line-height:1.6;margin:0 0 var(--space-4);">${corpo}</p>
        <div class="flex gap-2">
          <button class="btn btn-secondary btn-block" id="cmCancelar">${textoCancelar}</button>
          <button class="btn ${perigoso ? 'btn-secondary' : 'btn-primary'} btn-block" id="cmConfirmar" ${perigoso ? 'style="color:var(--status-erro);"' : ''}>${textoConfirmar}</button>
        </div>
      </div>`;
    document.body.appendChild(overlay);
    const fechar = (valor) => { overlay.remove(); resolve(valor); };
    overlay.querySelector('#cmCancelar').addEventListener('click', () => fechar(false));
    overlay.querySelector('#cmConfirmar').addEventListener('click', () => fechar(true));
    overlay.addEventListener('click', (e) => { if (e.target === overlay) fechar(false); });
  });
}

// Promise<void> -- só um aviso com "OK".
export function avisar({ titulo, corpo }) {
  return new Promise((resolve) => {
    const overlay = criarOverlay();
    overlay.innerHTML = `
      <div class="card" style="width:100%;max-width:400px;">
        <div class="mono-label mb-2">${titulo}</div>
        <p style="font-size:13.5px;line-height:1.6;margin:0 0 var(--space-4);">${corpo}</p>
        <button class="btn btn-primary btn-block" id="cmOk">OK</button>
      </div>`;
    document.body.appendChild(overlay);
    const fechar = () => { overlay.remove(); resolve(); };
    overlay.querySelector('#cmOk').addEventListener('click', fechar);
    overlay.addEventListener('click', (e) => { if (e.target === overlay) fechar(); });
  });
}
