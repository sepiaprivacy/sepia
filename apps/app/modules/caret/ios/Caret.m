// React Native 0.88 can move the caret back while somebody types quickly into a field, so that "store-review" becomes
// "sre-review…to". A legal name goes into letters as it stands in the field.
//
// What happens: every key makes the field report its text, and React Native hands that same text back to the field a
// moment later (RCTTextInputComponentView updateState:). It only writes it when it differs, attributes included. The very
// first letter differs, because UIKit adds the field's own attributes to it after it was reported. So "s" is written over
// "s" while the next keys are on their way, and iOS puts the caret back behind it after they have landed.
//
// The text is the same, and a one-line field is drawn with its defaultTextAttributes, which React Native sets by itself.
// So nothing has to be written. RCTUITextField has no setAttributedText: of its own: this adds one, and replaces nothing.
// Look at this again with every React Native version: test/caret.test.ts fails when it changes.

#import <React/RCTUITextField.h>

@interface RCTUITextField (SepiaCaret)
@end

@implementation RCTUITextField (SepiaCaret)

- (void)setAttributedText:(NSAttributedString *)attributedText
{
  if (self.isFirstResponder && attributedText.length > 0 && [attributedText.string isEqualToString:self.attributedText.string]) {
    return;
  }
  [super setAttributedText:attributedText];
}

@end
