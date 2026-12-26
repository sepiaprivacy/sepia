import XCTest

// Signs in to the store reviewers' demo account the way a reviewer does, by typing, and photographs the screens of the
// store listing. Started by ../capture.sh, which passes the address, the key and the folder for the pictures.
final class Capture: XCTestCase {
  let app = XCUIApplication(bundleIdentifier: "com.sepiaprivacy.app")
  var out: URL!

  override func setUpWithError() throws {
    continueAfterFailure = false
    out = URL(fileURLWithPath: try XCTUnwrap(ProcessInfo.processInfo.environment["OUT"]))
  }

  func testScreens() throws {
    let env = ProcessInfo.processInfo.environment
    app.launch()
    try signIn(email: try XCTUnwrap(env["REVIEW_EMAIL"]), key: try XCTUnwrap(env["REVIEW_KEY"]))

    see("Hi, Jordan")
    shoot("home")

    go("people-search")
    see("Where you are listed")
    let sites = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS 'Findalong' OR label CONTAINS 'Neighborly Index'")).firstMatch
    XCTAssertTrue(sites.waitForExistence(timeout: 45), app.debugDescription)
    shoot("people-search")

    go("home")
    see("Hi, Jordan")
    // Home names each question in one line; its page has the choices and what follows from them.
    tapStarting("Is this you on")
    see("Not me")
    shoot("question")

    go("requests")
    see("Northwind Data")
    shoot("requests")
    tapStarting("Northwind Data")
    see("Letters and replies")
    shoot("letter")

    go("family")
    see("Maya Kim")
    shoot("family")
  }

  /// What a reviewer checks for guideline 5.1.1(v): the account goes for good, from inside the app, and the demo is new again.
  func testDeleteTheAccount() throws {
    let env = ProcessInfo.processInfo.environment
    let (email, key) = (try XCTUnwrap(env["REVIEW_EMAIL"]), try XCTUnwrap(env["REVIEW_KEY"]))
    app.launch()
    try signIn(email: email, key: key)
    see("Hi, Jordan")
    go("delete-account")
    see("Delete your account")
    shoot("x-delete-top")
    find("Also delete the data of everyone I manage").tap()
    let field = app.textFields.firstMatch
    scroll(to: field)
    field.tap()
    field.typeText("DELETE")
    let button = app.buttons["Delete my account permanently"]
    scroll(to: button)
    button.tap()
    see("deleted")
    shoot("x-deleted")
    app.terminate()
    app.launch()
    try signIn(email: email, key: key)
    see("Hi, Jordan")
    shoot("x-new-account")
  }

  // MARK: steps

  private func signIn(email: String, key: String) throws {
    if text("Hi, Jordan").waitForExistence(timeout: 6) { return }
    // A new phone starts on sign-up, one that had an account on sign-in.
    if !app.buttons["Email me a sign-in link"].exists { tap("Sign in") }
    type(email, into: "Email")
    tap("Email me a sign-in link")
    type(key, into: "Demo key")
    tap("Sign in")
  }

  private func go(_ page: String) { app.open(URL(string: "sepiaprivacy:///\(page)")!) }

  private func find(_ label: String) -> XCUIElement {
    let e = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label)).firstMatch
    XCTAssertTrue(e.waitForExistence(timeout: 45), "never showed \(label)\n\(app.debugDescription)")
    scroll(to: e)
    return e
  }

  private func scroll(to e: XCUIElement) {
    for _ in 0..<12 where !e.isHittable { app.swipeUp(velocity: .slow) }
  }

  private func text(_ start: String) -> XCUIElement {
    app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
  }

  private func see(_ start: String, or other: String? = nil) {
    let labels = [start, other].compactMap { $0 }
    let found = app.descendants(matching: .any).matching(NSPredicate(format: labels.map { _ in "label CONTAINS[c] %@" }.joined(separator: " OR "), argumentArray: labels)).firstMatch
    XCTAssertTrue(found.waitForExistence(timeout: 45), "never showed \(start)\n\(app.debugDescription)")
  }

  private func tap(_ label: String) {
    let hits = app.descendants(matching: .any).matching(NSPredicate(format: "label == %@", label))
    XCTAssertTrue(hits.firstMatch.waitForExistence(timeout: 45), "nothing to tap called \(label)\n\(app.debugDescription)")
    (hits.allElementsBoundByIndex.last { $0.isHittable } ?? hits.firstMatch).tap()
  }

  private func tapStarting(_ start: String) {
    XCTAssertTrue(text(start).waitForExistence(timeout: 45), "nothing to tap that starts with \(start)\n\(app.debugDescription)")
    scroll(to: text(start))
    text(start).tap()
  }

  private func type(_ value: String, into label: String) {
    let field = app.textFields[label]
    XCTAssertTrue(field.waitForExistence(timeout: 45), "no field called \(label)\n\(app.debugDescription)")
    // A robot types faster than anybody, and on a busy computer the first letters have come out in the wrong order. That is
    // said in the log, not hidden, and tried again at the speed of a person.
    for pause in [0.0, 0.12, 0.25] {
      field.tap()
      if pause > 0, let shown = field.value as? String { field.typeText(String(repeating: XCUIKeyboardKey.delete.rawValue, count: shown.count)) }
      if pause == 0 { field.typeText(value) } else { for c in value { field.typeText(String(c)); Thread.sleep(forTimeInterval: pause) } }
      if (field.value as? String) == value { return }
      print("SCRAMBLED \(label): \(field.value ?? "")")
    }
    XCTFail("\(label) never held what was typed")
  }

  private func shoot(_ name: String) {
    // Fades and pictures from the server come in within a moment.
    Thread.sleep(forTimeInterval: 2.5)
    let png = XCUIScreen.main.screenshot().pngRepresentation
    try? FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
    XCTAssertNoThrow(try png.write(to: out.appendingPathComponent("\(name).png")))
  }
}
