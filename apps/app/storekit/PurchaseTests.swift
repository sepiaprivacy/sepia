// Drives the real app on a simulator through every way a purchase can go, against StoreKit's local test environment
// (Sepia.storekit), the real API and a stand-in for RevenueCat. Run by scripts/ios-store-test.sh. README.md says what
// this proves and what only the real stores can.
//
// StoreKit testing: https://developer.apple.com/documentation/xcode/setting-up-storekit-testing-in-xcode

import StoreKit
import XCTest

private let bundle = "com.sepiaprivacy.app"
private let env = ProcessInfo.processInfo.environment
private let api = env["API"] ?? "http://localhost:8797"
private let store = env["STORE"] ?? "http://localhost:8799"
private let mail = "http://localhost:8025"
private let shots = env["SHOTS"].flatMap { $0.isEmpty ? nil : $0 }

final class PurchaseTests: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: bundle)

  override func setUpWithError() throws {
    continueAfterFailure = false
    if let only = env["ONLY"], !only.isEmpty, !name.contains(only) { throw XCTSkip("another test was asked for") }
    app.terminate()
    _ = get("\(store)/down", post: "off")
    // The simulator's store cleans up after a reinstalled app when somebody first talks to it. This does, and after that
    // the plans go where Xcode would have put them.
    _ = SKPaymentQueue.canMakePayments()
    SKPaymentQueue.default().restoreCompletedTransactions()
    Thread.sleep(forTimeInterval: 3)
    try plans()
  }

  /// Writes the two plans for the simulator's store, with the settings Xcode offers under Editor in a .storekit file.
  /// (SKTestSession sets the same ones, but only in a runner that Xcode started.) `fresh`: with no purchase made yet.
  func plans(_ settings: [String: Any] = [:], fresh: Bool = true) throws {
    var file = try JSONSerialization.jsonObject(with: Data(contentsOf: Bundle(for: Self.self).url(forResource: "Sepia", withExtension: "storekit")!)) as! [String: Any]
    file["settings"] = (file["settings"] as! [String: Any]).merging(settings) { $1 }
    let dir = URL(fileURLWithPath: env["PLANS"]!)
    if fresh { try? FileManager.default.removeItem(at: dir) }
    try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
    try JSONSerialization.data(withJSONObject: file).write(to: dir.appendingPathComponent("Configuration.storekit"))
  }

  // ── helpers ──

  @discardableResult
  func get(_ url: String, post: String? = nil) -> String {
    var r = URLRequest(url: URL(string: url)!)
    if let post { r.httpMethod = "POST"; r.httpBody = post.data(using: .utf8) }
    let done = DispatchSemaphore(value: 0)
    var out = ""
    URLSession.shared.dataTask(with: r) { d, _, _ in out = d.flatMap { String(data: $0, encoding: .utf8) } ?? ""; done.signal() }.resume()
    _ = done.wait(timeout: .now() + 20)
    return out
  }

  func shot(_ name: String) {
    let png = XCUIScreen.main.screenshot().pngRepresentation
    if let shots { try? png.write(to: URL(fileURLWithPath: "\(shots)/\(name).png")) }
  }

  func text(_ part: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch }
  func see(_ part: String, _ wait: TimeInterval = 60, file: StaticString = #filePath, line: UInt = #line) {
    if !text(part).waitForExistence(timeout: wait) { shot("missing-\(name.filter(\.isLetter))"); XCTFail("not on the screen: \(part)", file: file, line: line) }
  }
  func press(_ label: String, file: StaticString = #filePath, line: UInt = #line) {
    let b = app.buttons[label].firstMatch
    guard b.waitForExistence(timeout: 60) else { shot("missing-\(name.filter(\.isLetter))"); return XCTFail("no button: \(label)", file: file, line: line) }
    for _ in 0..<8 where !b.isHittable { app.swipeUp(velocity: .slow) }
    b.tap()
  }
  func top() { for _ in 0..<4 { app.swipeDown(velocity: .fast) } }
  func open(_ path: String) { app.open(URL(string: "sepiaprivacy://\(path)")!) }

  /// The store's own windows, which belong to the system and not to the app.
  func sheet(_ label: String) {
    let hosts = ["com.apple.springboard", "com.apple.ios.StoreKitUIService", "com.apple.PassbookUIService"].map { XCUIApplication(bundleIdentifier: $0) } + [app]
    for _ in 0..<120 {
      for host in hosts {
        let b = host.buttons[label].firstMatch
        if b.exists && b.isHittable { shot("\(name.filter(\.isLetter))-\(label)"); b.tap(); return }
      }
      Thread.sleep(forTimeInterval: 0.5)
    }
    shot("no-sheet-\(name.filter(\.isLetter))")
    XCTFail("no store window with: \(label)")
  }

  /// After a purchase the store says "You're all set" in a window of its own.
  func allSet() {
    let ok = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["OK"].firstMatch
    if ok.waitForExistence(timeout: 20) { ok.tap() }
  }

  /// A new account through the app's own sign-up and the emailed link.
  func signUp(_ who: String) {
    app.launch()
    let out = app.textFields.firstMatch
    if !out.waitForExistence(timeout: 15) { signOut() }
    let start = app.buttons["Create an account"].firstMatch
    if start.waitForExistence(timeout: 3) { start.tap() }
    let email = "\(who)-\(Int(Date().timeIntervalSince1970))@example.com"
    let field = app.textFields.firstMatch
    XCTAssertTrue(field.waitForExistence(timeout: 90))
    field.tap()
    field.typeText(email)
    press("Create my account")
    see("Check your inbox")
    var token: String?
    for _ in 0..<40 where token == nil {
      let list = get("\(mail)/api/v1/search?query=to:\(email)")
      if let id = list.range(of: #""ID":"([^"]+)""#, options: .regularExpression).map({ String(list[$0].dropFirst(6).dropLast()) }) {
        let body = get("\(mail)/api/v1/message/\(id)")
        if let t = body.range(of: #"token=[A-Za-z0-9_\-%.]+"#, options: .regularExpression) { token = String(body[t].dropFirst(6)) }
      }
      Thread.sleep(forTimeInterval: 0.5)
    }
    open("/auth/open?token=\(token ?? "none")")
    Thread.sleep(forTimeInterval: 4)
  }

  func signOut() {
    open("/settings")
    for _ in 0..<14 where !(app.buttons["Sign out"].firstMatch.exists && app.buttons["Sign out"].firstMatch.isHittable) { app.swipeUp(velocity: .fast) }
    press("Sign out")
    let sure = app.buttons.matching(identifier: "Sign out")
    if sure.count > 1 { sure.element(boundBy: sure.count - 1).tap() }
    XCTAssertTrue(app.textFields.firstMatch.waitForExistence(timeout: 30))
  }

  func plan() {
    open("/plan")
    see("Your plan")
  }

  /// What the stand-in was asked and what it sent.
  func asked(_ what: String) -> Int { get("\(store)/log").components(separatedBy: what).count - 1 }

  /// Apple's server speaks, through the stand-in.
  func tell(_ what: String) { XCTAssertTrue(get("\(store)/apple", post: what).contains("ok")) }

  /// Leaves the app and comes back, as often as it takes for the page to say it.
  func back(until words: String, file: StaticString = #filePath, line: UInt = #line) {
    for _ in 0..<12 where !text(words).exists {
      XCUIDevice.shared.press(.home)
      Thread.sleep(forTimeInterval: 1)
      app.activate()
      Thread.sleep(forTimeInterval: 2)
    }
    see(words, 2, file: file, line: line)
  }

  func buy(_ label: String) {
    press(label)
    sheet("Subscribe")
    allSet()
  }

  // ── the tests ──

  /// Before: price, terms and links beside the button, and no word about a code. Then a purchase, an upgrade that
  /// starts at once, and a downgrade that waits.
  func testBuyUpgradeDowngrade() throws {
    signUp("buyer")
    plan()
    see("Choose a plan")
    see("$69")
    see("$149")
    see("renews every year at the price shown until you cancel")
    see("Terms")
    see("Privacy Policy")
    XCTAssertFalse(text("code").exists, "the iPhone app names a code")
    XCTAssertFalse(text("sepiaprivacy.com").exists, "the iPhone app names another place to buy")
    shot("1-free")

    buy("Choose Sepia Privacy")
    see("Sepia Privacy is on.", 120)
    see("Billed through the App Store")
    shot("2-sepia")

    see("Apple refunds the unused part")
    buy("Upgrade to Sepia Family")
    see("Sepia Family is on.", 120)
    shot("3-family")

    see("The other people in your household are not covered after that")
    buy("Switch to Sepia Privacy")
    see("Sepia Privacy starts when your plan renews", 60)
    see("Starts at your next renewal")
    shot("4-downgrade-waits")
  }

  /// What the store tells our server and never the phone: a failed payment with its grace period, then a refund. The
  /// person comes back to the app and reads it there.
  func testFailedPaymentThenRefund() throws {
    signUp("payer")
    plan()
    buy("Choose Sepia Privacy")
    see("Sepia Privacy is on.", 120)
    tell("payment-fails")
    back(until: "A payment failed. Update it in the App Store")
    see("Your plan stays on until")
    shot("payment-failed")
    tell("refund")
    back(until: "Your plan was refunded")
    see("Choose Sepia Privacy")
    shot("refunded")
  }

  func testCancelIsOneTapAndSaysWhenItEnds() throws {
    signUp("leaver")
    plan()
    buy("Choose Sepia Privacy")
    see("Sepia Privacy is on.", 120)
    press("Manage or cancel subscription")
    Thread.sleep(forTimeInterval: 6)
    shot("manage")
    app.terminate()
    tell("cancel")
    app.launch()
    plan()
    back(until: "Canceled. It stays on until")
    shot("canceled")
  }

  /// Ask to Buy: the parent has not answered yet.
  func testAskToBuyWaits() throws {
    try plans(["_askToBuyEnabled": true])
    signUp("child")
    plan()
    press("Choose Sepia Privacy")
    sheet("Subscribe")
    let ask = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["Ask"].firstMatch
    if ask.waitForExistence(timeout: 10) { shot("ask-window"); ask.tap() }
    see("Your purchase is waiting for approval", 60)
    shot("ask-waiting")
  }

  func testClosedSheetSaysNothing() throws {
    signUp("closer")
    plan()
    press("Choose Sepia Privacy")
    sheet("Cancel")
    Thread.sleep(forTimeInterval: 3)
    XCTAssertTrue(app.buttons["Choose Sepia Privacy"].firstMatch.exists)
    XCTAssertFalse(text("did not go through").exists || text("is on.").exists)
    shot("closed")
  }

  func testStoreRefuses() throws {
    try plans(["_failTransactionsEnabled": true])
    signUp("refused")
    plan()
    press("Choose Sepia Privacy")
    sheet("Subscribe")
    let ok = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["OK"].firstMatch
    if ok.waitForExistence(timeout: 8) { ok.tap() }
    Thread.sleep(forTimeInterval: 3)
    shot("refused")
    XCTAssertTrue(app.buttons["Choose Sepia Privacy"].firstMatch.waitForExistence(timeout: 60), "the button did not come back")
    XCTAssertFalse(text("is on.").exists)
  }

  /// The connection breaks after Apple has taken the money. Nobody is told to buy again, and the plan comes by itself.
  func testConnectionLostAfterTheMoney() throws {
    signUp("unlucky")
    plan()
    see("$69")
    _ = get("\(store)/down", post: "on")
    buy("Choose Sepia Privacy")
    see("If you were charged, the plan starts by itself", 90)
    shot("lost")
    app.terminate()
    _ = get("\(store)/down", post: "off")
    app.launch()
    Thread.sleep(forTimeInterval: 15)
    plan()
    see("Billed through the App Store", 40)
    shot("lost-and-found")
  }

  /// Two accounts on one phone with one Apple Account: the second one restores, the plan moves, the first one is told.
  func testRestoreMovesThePlan() throws {
    signUp("first")
    plan()
    buy("Choose Sepia Privacy")
    see("Sepia Privacy is on.", 120)
    signOut()
    signUp("second")
    plan()
    see("Choose a plan")
    XCTAssertFalse(text("Billed through").exists, "the second account has the first one's plan")
    press("Restore purchases")
    see("Restored: Sepia Privacy.", 60)
    shot("restored")
    XCTAssertGreaterThan(asked("webhook TRANSFER -> 200"), 0)
  }
}
