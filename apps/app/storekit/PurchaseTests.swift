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
  var signedUp = ""

  override func setUpWithError() throws {
    continueAfterFailure = false
    if let only = env["ONLY"], !only.isEmpty, !name.contains(only) { throw XCTSkip("another test was asked for") }
    if name.contains("NothingForSale") { return }
    app.terminate()
    _ = get("\(store)/down", post: "off")
    // The simulator's store cleans up after a reinstalled app when somebody first talks to it. This does, and after that
    // the plans go where Xcode would have put them.
    SKProductsRequest(productIdentifiers: ["none"]).start()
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
  func get(_ url: String, post: String? = nil, headers: [String: String] = [:]) -> String {
    var r = URLRequest(url: URL(string: url)!)
    for (k, v) in headers { r.setValue(v, forHTTPHeaderField: k) }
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

  func text(_ part: String) -> XCUIElement { app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS[c] %@", part)).firstMatch }
  func see(_ part: String, _ wait: TimeInterval = 60, file: StaticString = #filePath, line: UInt = #line) {
    if !text(part).waitForExistence(timeout: wait) { shot("missing-\(name.filter(\.isLetter))"); XCTFail("not on the screen: \(part)", file: file, line: line) }
  }
  /// An access code, that is. "Plain code" is how the free audit reads a site.
  var namesACode: Bool { ["access code", "a code", "your code", "another code"].contains { text($0).exists } }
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
    for host in hosts { print("windows of", host, host.buttons.allElementsBoundByIndex.prefix(20).map(\.label)) }
    XCTFail("no store window with: \(label)")
  }

  /// After a purchase the store says "You're all set" in a window of its own.
  func allSet() {
    let ok = XCUIApplication(bundleIdentifier: "com.apple.springboard").buttons["OK"].firstMatch
    if ok.waitForExistence(timeout: 20) { ok.tap() }
  }

  /// What the link in the newest sign-in email to this address carries: `token=…`, and for the app `&ask=…`.
  func link(to email: String) -> String? {
    for _ in 0..<60 {
      let list = get("\(mail)/api/v1/search?query=to:\(email)")
      if let id = list.range(of: #""ID":"([^"]+)""#, options: .regularExpression).map({ String(list[$0].dropFirst(6).dropLast()) }) {
        let body = get("\(mail)/api/v1/message/\(id)")
        if let t = body.range(of: #"token=[A-Za-z0-9_\-%.]+(\\u0026ask=\w+|&ask=\w+)?"#, options: .regularExpression) { return String(body[t]).replacingOccurrences(of: "\\u0026", with: "&") }
      }
      Thread.sleep(forTimeInterval: 0.5)
    }
    return nil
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
    XCTAssertEqual(field.value as? String, email)
    press("Create my account")
    see("Check your inbox")
    signedUp = email
    open("/auth/open?\(link(to: email) ?? "none")")
    // Signed in when the app is somewhere else than sign-up.
    for _ in 0..<60 where text("Check your inbox").exists || app.buttons["Create my account"].exists { Thread.sleep(forTimeInterval: 1) }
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

  /// Before: price, terms and links beside the button, and no word about a code. Then a purchase, a person
  /// added at once, and fewer people from the renewal.
  func testBuyAddAPersonAndTakeOneOff() throws {
    signUp("buyer")
    plan()
    see("Choose how many people")
    see("First person")
    see("$69")
    // The total for two before anything is bought, and back to one.
    press("Add a person, $49 a year")
    see("$118")
    press("One less")
    see("renews every year at the price shown until you cancel")
    see("Terms")
    see("Privacy Policy")
    XCTAssertFalse(namesACode, "the iPhone app names a code")
    XCTAssertFalse(text("sepiaprivacy.com").exists, "the iPhone app names another place to buy")
    shot("1-free")

    buy("Choose Sepia Privacy")
    see("Sepia Privacy is on.", 120)
    see("Billed through the App Store")
    shot("2-sepia")

    press("Add a person, $49 a year")
    see("Apple refunds the unused part")
    buy("Add a person")
    see("Sepia Privacy for 2 people is on.", 120)
    shot("3-two-people")

    press("One less")
    see("Until then Sepia Privacy for 2 people stays on")
    buy("Change to one person")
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
    sheet("Close")
    Thread.sleep(forTimeInterval: 3)
    XCTAssertTrue(app.buttons["Choose Sepia Privacy"].firstMatch.exists)
    XCTAssertFalse(text("did not go through").exists || text("is on.").exists)
    shot("closed")
  }

  func testStoreRefuses() throws {
    try plans(["_storeKitErrors": [["current": ["index": 0, "type": "generic"], "enabled": true, "name": "Purchase"]]])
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

  /// Name and place, up to the audit's results.
  func setUpToTheAudit() {
    press("Let's begin")
    let field = app.textFields.firstMatch
    XCTAssertTrue(field.waitForExistence(timeout: 60))
    field.tap()
    Thread.sleep(forTimeInterval: 2)
    field.typeText("Jordan Example")
    press("Continue")
    see("Where do you live?")
    let search = app.textFields.firstMatch
    search.tap()
    Thread.sleep(forTimeInterval: 2)
    search.typeText("California")
    app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "California")).firstMatch.tap()
    // What the press does is said beside it, before it is done.
    see("types your name and place into")
    press("Start the free audit")
  }

  /// On to the page with the plans.
  func setUpToThePlans() {
    setUpToTheAudit()
    let on = app.buttons.matching(NSPredicate(format: "label IN %@", ["Have Sepia remove them", "Set up removal"])).firstMatch
    XCTAssertTrue(on.waitForExistence(timeout: 180), "the audit did not finish")
    on.tap()
    press("Set it up")
  }

  /// A code used on the web, for the account that is signed in here: a sign-in link of the browser's own, then the code.
  func useCodeOnTheWeb(_ code: String) {
    let web = ["origin": "http://localhost:8081", "content-type": "application/json"]
    _ = get("\(api)/api/auth/sign-in/magic-link", post: "{\"email\":\"\(signedUp)\",\"callbackURL\":\"http://localhost:8081/auth/callback\"}", headers: web)
    Thread.sleep(forTimeInterval: 4)
    _ = get("\(api)/api/auth/magic-link/verify?\(link(to: signedUp) ?? "none")")
    XCTAssertTrue(get("\(api)/api/billing/code", post: "{\"code\":\"\(code)\"}", headers: web).contains("\"people\":"))
  }

  /// What the reviewers' demo account and everybody with a code for several people can do: buy a smaller plan while the bigger one is free. The
  /// purchase must be seen, must not be offered again, and nothing may say that nothing is charged.
  func testBuyBehindABiggerFreePlan() throws {
    let code = try XCTUnwrap(env["PEOPLE_CODE"].flatMap { $0.isEmpty ? nil : $0 }, "ios-store-test.sh passes a code for 5 people: --people CODE")
    signUp("coded")
    useCodeOnTheWeb(code)
    plan()
    back(until: "Free until")
    see("Sepia Privacy for 5 people")
    for _ in 1...4 { press("One less") }
    see("If you buy a plan now, you are charged today")
    shot("code-before")
    buy("Choose Sepia Privacy")
    see("You bought Sepia Privacy. Sepia Privacy for 5 people stays on, free, until", 120)
    see("You also bought Sepia Privacy in the App Store. It renews on")
    shot("code-bought")
    for again in [false, true] {
      if again { app.terminate(); app.launch(); plan(); see("You also bought Sepia Privacy in the App Store") }
      XCTAssertFalse(app.buttons["Choose Sepia Privacy"].exists, "it is offered again")
      XCTAssertFalse(text("nothing is charged").exists, "it says that nothing is charged")
    }
    shot("code-after-restart")
    XCTAssertFalse(namesACode, "the iPhone app names a code")
  }

  /// The other page that sells: the plan step of setup, with the same terms beside the button.
  func testBuyDuringSetup() throws {
    signUp("starter")
    setUpToThePlans()
    see("One plan, for as many as you add.")
    see("$69/year")
    see("$69.00 a year. Renews every year until you cancel.")
    see("renews every year at the price shown until you cancel")
    see("Restore purchases")
    XCTAssertFalse(namesACode, "the iPhone app names a code")
    shot("setup-plans")
    buy("Choose Sepia Privacy")
    let next = app.buttons["Choose what letters say"].firstMatch
    XCTAssertTrue(next.waitForExistence(timeout: 90) || text("letters").exists)
    XCTAssertTrue(get("\(store)/log").contains("webhook INITIAL_PURCHASE"))
    Thread.sleep(forTimeInterval: 3)
    shot("setup-after")
  }

  /// Today's state, before there is a store: run with `--today` against a local-stack without `--store`. No price, no code,
  /// no button that leads nowhere. Then a code is used on the web, and the plan works here.
  func testNothingForSaleYet() throws {
    guard let code = env["CODE"], !code.isEmpty else { throw XCTSkip("needs --today") }
    signUp("today")
    setUpToTheAudit()
    let done = app.buttons["Open my dashboard"].firstMatch
    XCTAssertTrue(done.waitForExistence(timeout: 180), "the audit did not finish")
    XCTAssertFalse(app.buttons["Have Sepia remove them"].exists || app.buttons["Set up removal"].exists, "removal is offered, and cannot be had here")
    shot("today-setup")
    let nothing = { (page: String) in
      XCTAssertFalse(self.namesACode, "\(page) names a code")
      for word in ["$69", "$49", "website", "See plans", "Restore purchases", "Choose Sepia"] { XCTAssertFalse(self.text(word).exists, "\(page) says \(word)") }
    }
    nothing("setup")
    press("Open my dashboard")
    see("You are on the free audit")
    shot("today-home")
    nothing("Home")
    plan()
    see("Plans are not in this app yet")
    shot("today-plan")
    nothing("Your plan")
    open("/pricing")
    see("What the plan includes")
    shot("today-pricing")
    XCTAssertFalse(text("$69").exists || text("There are no iPhone or Android apps yet").exists)

    useCodeOnTheWeb(code)
    plan()
    back(until: "Free until")
    see("Sepia Privacy for 5 people")
    XCTAssertFalse(namesACode, "the iPhone app names a code")
    shot("today-with-a-plan")
  }
}
