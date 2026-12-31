export * from "react-test-renderer";

import * as ReactTestRenderer from "react-test-renderer";

export const act = ReactTestRenderer.act;

export default (ReactTestRenderer as unknown as { default?: any }).default ?? ReactTestRenderer;
