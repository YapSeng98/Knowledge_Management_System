// Dark (the Lumen default) or light (the sun button), kept on this device; set before the page paints.
(function () {
  var t = null
  try { t = localStorage.getItem('kms2:theme') } catch (e) {}
  if (t !== 'light' && t !== 'dark') t = 'dark'
  document.documentElement.dataset.theme = t
})()
