// SPDX-License-Identifier: MIT
pragma solidity 0.8.24;

import {Script, console} from "forge-std/Script.sol";
import {KnockBond} from "../src/KnockBond.sol";

contract Deploy is Script {
    function run() external returns (KnockBond bond) {
        vm.startBroadcast(vm.envUint("DEPLOYER_PRIVATE_KEY"));
        bond = new KnockBond();
        vm.stopBroadcast();
        console.log("KnockBond", address(bond));
    }
}
