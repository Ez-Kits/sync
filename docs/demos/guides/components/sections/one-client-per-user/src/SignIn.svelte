<script lang="ts">
  import { signInAs } from "firebase/auth";
</script>

<div class="row">
  <button type="button" onclick={() => signInAs("ada")}>Sign in as Ada</button>
  <button type="button" onclick={() => signInAs("grace")}>Sign in as Grace</button>
</div>
