import { describe, expect, it } from "vitest";
import { InventoryPage } from "./InventoryPage";
import { ProductsPage } from "./ProductsPage";

describe("旧库存页导出兼容", () => {
  it("复用合并后的产品管理页，不保留独立库存页面实现", () => {
    expect(InventoryPage).toBe(ProductsPage);
  });
});
