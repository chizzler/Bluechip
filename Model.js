// Prefer the BlueZ alias (`name`) so renames show up; it falls back to an
// address-like string when a device has no real name, so skip that case.
function deviceLabel(device) {
  if (!device) return ""
  var alias = String(device.name || "").trim()
  if (alias !== "" && !isAddressLike(alias) && !isUuidLike(alias)) return alias
  return String(device.deviceName || alias).trim()
}

function toArray(values) {
  if (!values) return []
  if (Array.isArray(values)) return values.slice()

  var length = Number(values.length || 0)
  if (!isFinite(length) || length <= 0) return []

  var list = []
  for (var i = 0; i < length; i++) list.push(values[i])
  return list
}

function isUuidLike(value) {
  var text = String(value || "").trim()
  if (text === "") return false
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)
    || /^[0-9a-f]{32}$/i.test(text)
    || /^0x[0-9a-f]{4,32}$/i.test(text)
    || /^0000[0-9a-f]{4}-0000-1000-8000-00805f9b34fb$/i.test(text)
}

function isAddressLike(value) {
  var text = String(value || "").trim()
  return /^([0-9a-f]{2}[:-]){5}[0-9a-f]{2}$/i.test(text)
}

function normalizedAddress(value) {
  return String(value || "").trim().toLowerCase().replace(/[^0-9a-f]/g, "")
}

function hasHumanName(device) {
  var label = deviceLabel(device)
  return label !== "" && !isUuidLike(label) && !isAddressLike(label)
}

function hasConnectedDevice(devices) {
  var values = toArray(devices)
  for (var i = 0; i < values.length; i++) {
    var d = values[i]
    if (d && d.connected && hasHumanName(d)) return true
  }
  return false
}

function nodeProps(node) {
  return node && node.ready && node.properties ? node.properties : {}
}

function nodeText(node) {
  var props = nodeProps(node)
  return [
    node ? node.name : "",
    node ? node.description : "",
    node ? node.nickname : "",
    node ? node.nick : "",
    props["node.name"],
    props["node.description"],
    props["node.nick"],
    props["device.name"],
    props["device.description"],
    props["device.product.name"],
    props["device.alias"],
    props["device.string"],
    props["api.bluez5.address"],
    props["bluez5.address"],
    props["media.name"]
  ].join(" ").toLowerCase()
}

function bluetoothSinkMatchesDevice(node, device) {
  if (!node || !node.isSink || node.isStream || !device) return false

  var address = normalizedAddress(device.address)
  var text = nodeText(node)
  if (address !== "" && normalizedAddress(text).indexOf(address) !== -1) return true

  var label = deviceLabel(device).toLowerCase()
  return label !== "" && text.indexOf(label) !== -1
}

function sortedByLabel(devices) {
  var list = toArray(devices)
  list.sort(function(a, b) { return deviceLabel(a).localeCompare(deviceLabel(b)) })
  return list
}

// Primitives-only projection of a BlueZ device for list-model rows. Holding
// the Device QObject in model data puts a live wrapper into every delegate's
// var property, and BlueZ churn (discovery timeouts, unpair) can destroy the
// object while a delegate is still incubating, which segfaults quickshell.
// Actions resolve the backend object via Panel.deviceFor().
//
// Every row carries the same primitive fields so a QML ListModel fixes a
// complete role schema from the first entry and can update rows in place
// without tearing down delegates during scans.
var rowKeys = [
  "key",
  "address",
  "name",
  "deviceName",
  "connected",
  "state",
  "batteryAvailable",
  "battery",
  "pairing",
  "paired",
  "bonded",
  "trusted",
  "blocked",
  "icon",
  "section",
  "indexInSection",
  "showSeparator"
]

function deviceRow(d, section, indexInSection, showSeparator) {
  if (!d) return null
  var address = String(d.address || "")
  var sec = String(section || "")
  return {
    key: sec !== "" ? sec + ":" + address : address,
    address: address,
    name: String(d.name || ""),
    deviceName: String(d.deviceName || ""),
    connected: !!d.connected,
    state: d.state !== undefined ? Number(d.state) : -1,
    batteryAvailable: !!d.batteryAvailable,
    battery: d.battery !== undefined ? Number(d.battery) : 0,
    pairing: !!d.pairing,
    paired: !!d.paired,
    bonded: !!d.bonded,
    trusted: !!d.trusted,
    blocked: !!d.blocked,
    icon: String(d.icon || ""),
    section: sec,
    indexInSection: Number(indexInSection || 0),
    showSeparator: !!showSeparator
  }
}

// Extra details from bt-details, keyed by lowercase MAC.
function extraFor(extras, address) {
  if (!extras || !address) return null
  return extras[String(address).toLowerCase()] || null
}

function titleCase(text) {
  text = String(text || "")
  return text.charAt(0).toUpperCase() + text.slice(1).toLowerCase()
}

// Linux power_supply capacity_level values, mapped onto a 5-segment gauge.
var levelSegments = { critical: 1, low: 2, normal: 3, high: 4, full: 5 }

// Kernel power_supply status values worth showing next to the level.
// "Discharging" and "Unknown" say nothing useful, so they map to "".
var chargeStates = { "Charging": "Charging", "Full": "Charged", "Not charging": "Not charging" }

// Gauge model for a row: { segments 0-5, low, label, state, charging }, or
// null when nothing reports a battery. Percentages fill one segment per 20%.
// The driver's status still applies when BlueZ supplies the percentage.
// QML passes Commons.I18n.formatNumber so the percentage uses the shell
// language's digits; without it the digits are plain.
function batteryLevel(row, extra, formatNumber) {
  var b = extra && extra.battery
  var pct = null
  if (row && row.batteryAvailable) pct = Math.round(row.battery * 100)
  else if (b && b.percent !== null && b.percent !== undefined) pct = b.percent
  var state = (b && chargeStates[b.status]) || ""
  var level = null

  if (pct !== null) {
    pct = Math.max(0, Math.min(100, pct))
    level = { segments: Math.ceil(pct / 20), low: pct <= 20, label: (typeof formatNumber === "function" ? formatNumber(pct) : String(pct)) + "%" }
  } else {
    var key = b ? String(b.level || "").toLowerCase() : ""
    if (!levelSegments[key]) return null
    level = { segments: levelSegments[key], low: levelSegments[key] <= 2, label: titleCase(key) }
  }
  level.state = state
  level.charging = state === "Charging"
  return level
}

// "Full", "80% · Charging", "Low · Not charging".
function batteryLabel(level) {
  if (!level) return ""
  return level.state ? level.label + " · " + level.state : level.label
}

var deviceTypes = {
  "audio-headset": "Headset",
  "audio-headphones": "Headphones",
  "audio-card": "Speaker",
  "input-gaming": "Game controller",
  "input-keyboard": "Keyboard",
  "input-mouse": "Mouse",
  "input-tablet": "Tablet",
  "phone": "Phone",
  "computer": "Computer",
  "video-display": "Display",
  "camera-video": "Camera",
  "printer": "Printer",
  "network-wireless": "Network device"
}

// Nerd Font (Material Design) glyph per BlueZ icon name. Unknown types return
// "" so the row keeps the plain Bluetooth glyph.
var deviceGlyphs = {
  "input-gaming": "󰊴",
  "audio-headphones": "󰋋",
  "audio-headset": "󰋎",
  "audio-card": "󰓃",
  "input-keyboard": "󰌌",
  "input-mouse": "󰍽",
  "input-tablet": "󰓶",
  "phone": "󰄜",
  "computer": "󰌢",
  "video-display": "󰍹",
  "camera-video": "󰄀",
  "printer": "󰐪"
}

function deviceGlyph(icon) {
  return deviceGlyphs[icon] || ""
}

function deviceType(icon) {
  if (!icon) return "Unknown"
  return deviceTypes[icon] || titleCase(String(icon).replace(/-/g, " "))
}

function deviceLists(devices) {
  var values = toArray(devices)
  var connected = []
  var known = []
  var discovered = []

  for (var i = 0; i < values.length; i++) {
    var d = values[i]
    if (!d || !hasHumanName(d)) continue
    if (d.connected) connected.push(d)
    else if (d.paired || d.bonded || d.trusted) known.push(d)
    else discovered.push(d)
  }

  return {
    connected: sortedByLabel(connected),
    known: sortedByLabel(known),
    discovered: sortedByLabel(discovered)
  }
}

function cloneMap(map) {
  var next = ({})
  for (var key in map || {}) next[key] = map[key]
  return next
}

function hasEntries(map) {
  for (var key in map || {}) return true
  return false
}

function pendingAction(actions, address) {
  return address && actions && actions[address] ? actions[address] : ""
}

function withPendingAction(actions, address, action) {
  return withEntry(actions, address, action || null)
}

// Copy of map with key set to value, or removed when value is null/undefined.
// A new object, so QML bindings that read the map re-evaluate.
function withEntry(map, key, value) {
  var next = cloneMap(map)
  if (!key) return next
  if (value === null || value === undefined) delete next[key]
  else next[key] = value
  return next
}

function visibleSections(lists, discovering) {
  var sections = []
  if (lists && lists.connected && lists.connected.length > 0) sections.push("connected")
  if (lists && lists.known && lists.known.length > 0) sections.push("known")
  if (discovering && lists && lists.discovered && lists.discovered.length > 0) sections.push("discovered")
  return sections
}

function sectionDevices(lists, section) {
  if (!lists) return []
  if (section === "connected") return lists.connected || []
  if (section === "known") return lists.known || []
  if (section === "discovered") return lists.discovered || []
  return []
}

if (typeof module !== "undefined") {
  module.exports = {
    deviceLabel: deviceLabel,
    toArray: toArray,
    isUuidLike: isUuidLike,
    isAddressLike: isAddressLike,
    normalizedAddress: normalizedAddress,
    hasHumanName: hasHumanName,
    hasConnectedDevice: hasConnectedDevice,
    nodeProps: nodeProps,
    nodeText: nodeText,
    bluetoothSinkMatchesDevice: bluetoothSinkMatchesDevice,
    sortedByLabel: sortedByLabel,
    rowKeys: rowKeys,
    deviceRow: deviceRow,
    extraFor: extraFor,
    batteryLevel: batteryLevel,
    batteryLabel: batteryLabel,
    deviceType: deviceType,
    deviceGlyph: deviceGlyph,
    deviceLists: deviceLists,
    cloneMap: cloneMap,
    hasEntries: hasEntries,
    pendingAction: pendingAction,
    withPendingAction: withPendingAction,
    visibleSections: visibleSections,
    sectionDevices: sectionDevices
  }
}
