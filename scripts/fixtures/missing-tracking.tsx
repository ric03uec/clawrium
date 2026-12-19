import { Button } from "@/design-system/button";
// Intentionally invalid: a consumer must not render a tracked primitive this way.
// verify-tracking asserts this fixture stays invalid; TypeScript would reject it too.
const invalidConsumer = <Button>Missing required tracking id</Button>;
export { invalidConsumer };
