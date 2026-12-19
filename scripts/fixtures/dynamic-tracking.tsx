import { Button } from "@/design-system/button";
const value = "BAD_VALUE";
export const Fixture = () => (
  <Button trackingId={`fixture.button.${value}`}>Invalid dynamic value</Button>
);
