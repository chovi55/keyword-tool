import { redirect } from "next/navigation";

// トップを開いたらそのままキーワード探しを使えるようにする（スマホから開く用途のため）
export default function Home() {
  redirect("/blog-keyword");
}
