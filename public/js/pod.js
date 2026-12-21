// Proof-of-delivery form: signature pad and photo capture.
// Without this script the extras stay hidden and the received-by name alone is sent.
// Photos are shrunk in the browser to a JPEG of at most 1280 px, so uploads stay small on mobile data.
(function () {
  const MAX_SIDE = 1280, QUALITY = 0.72

  function setUpSignature(form) {
    const canvas = form.querySelector(".signature-pad"), field = form.querySelector('input[name="signature"]')
    if (!canvas || !field) return
    const ctx = canvas.getContext("2d")
    let drawing = false, drawn = false, last = null
    const blank = () => { ctx.fillStyle = "#fff"; ctx.fillRect(0, 0, canvas.width, canvas.height); drawn = false }
    blank()
    ctx.lineWidth = 3; ctx.lineCap = "round"; ctx.lineJoin = "round"; ctx.strokeStyle = "#102554"
    const point = e => { const r = canvas.getBoundingClientRect(); return { x: (e.clientX - r.left) * canvas.width / r.width, y: (e.clientY - r.top) * canvas.height / r.height } }
    canvas.addEventListener("pointerdown", e => { drawing = true; last = point(e); canvas.setPointerCapture(e.pointerId); e.preventDefault() })
    canvas.addEventListener("pointermove", e => {
      if (!drawing) return
      const p = point(e)
      ctx.beginPath(); ctx.moveTo(last.x, last.y); ctx.lineTo(p.x, p.y); ctx.stroke()
      last = p; drawn = true; e.preventDefault()
    })
    const stop = () => { drawing = false }
    canvas.addEventListener("pointerup", stop); canvas.addEventListener("pointercancel", stop)
    form.querySelector("[data-clear-signature]")?.addEventListener("click", blank)
    form.addEventListener("submit", () => { field.value = drawn ? canvas.toDataURL("image/png") : "" })
  }

  function setUpPhoto(form) {
    const input = form.querySelector("[data-photo-input]"), field = form.querySelector('input[name="photo"]')
    const preview = form.querySelector(".photo-preview"), status = form.querySelector("[data-photo-status]")
    if (!input || !field) return
    input.addEventListener("change", () => {
      field.value = ""; preview.hidden = true
      const file = input.files && input.files[0]
      if (!file) { status.textContent = ""; return }
      status.textContent = "Preparing photo…"
      const url = URL.createObjectURL(file), img = new Image()
      img.onload = () => {
        const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight))
        const c = document.createElement("canvas")
        c.width = Math.round(img.naturalWidth * scale); c.height = Math.round(img.naturalHeight * scale)
        c.getContext("2d").drawImage(img, 0, 0, c.width, c.height)
        URL.revokeObjectURL(url)
        field.value = c.toDataURL("image/jpeg", QUALITY)
        preview.src = field.value; preview.hidden = false
        status.textContent = "Photo ready (" + Math.round(field.value.length * 0.75 / 1024) + " KB)."
      }
      img.onerror = () => { URL.revokeObjectURL(url); status.textContent = "That file could not be read as a photo. Try again." }
      img.src = url
    })
  }

  for (const form of document.querySelectorAll("form[data-pod]")) {
    form.querySelector(".pod-extras")?.removeAttribute("hidden")
    setUpSignature(form)
    setUpPhoto(form)
  }
})()
